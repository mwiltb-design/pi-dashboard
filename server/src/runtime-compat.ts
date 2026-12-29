import { realpathSync, statSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { basename, dirname, resolve, isAbsolute, extname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? ''

export interface PiLaunchConfig {
  command: string
  args: string[]
  cliPath: string
  source: 'env' | 'custom' | 'installed' | 'bundled'
  isElectronBinary: boolean
}

const RUNTIME_CONFIG_PATH = resolve(homedir(), '.pi-dashboard', 'pi-runtime.json')

export function getCustomPiPath(): string {
  try {
    if (existsSync(RUNTIME_CONFIG_PATH)) {
      const data = JSON.parse(readFileSync(RUNTIME_CONFIG_PATH, 'utf8'))
      if (typeof data.customPiPath === 'string' && data.customPiPath.trim()) {
        return data.customPiPath.trim()
      }
    }
  } catch {}
  return ''
}

export function setCustomPiPath(customPath: string | null | undefined): void {
  try {
    mkdirSync(dirname(RUNTIME_CONFIG_PATH), { recursive: true })
    const current = existsSync(RUNTIME_CONFIG_PATH)
      ? JSON.parse(readFileSync(RUNTIME_CONFIG_PATH, 'utf8'))
      : {}
    const updated = {
      ...current,
      customPiPath: customPath?.trim() || undefined,
    }
    writeFileSync(RUNTIME_CONFIG_PATH, JSON.stringify(updated, null, 2), 'utf8')
  } catch (err) {
    console.error('Failed to save custom Pi runtime config:', err)
  }
}

export function validatedPiPath(input: string): string | undefined {
  if (!isAbsolute(input) || /[\r\n]/.test(input)) return
  const localDrive = (file: string) => {
    const path = file.startsWith('\\\\?\\') ? file.slice(4) : file
    return /^[A-Za-z]:[\\/]/.test(path) && !path.slice(2).includes(':')
  }
  if (process.platform === 'win32' && !localDrive(input)) return
  // An npm launcher identifies the installation. Never interpret or execute its batch contents.
  if (process.platform === 'win32' && basename(input).toLowerCase() === 'pi.cmd') {
    try {
      const shim = realpathSync(input)
      if (!localDrive(shim) || basename(shim).toLowerCase() !== 'pi.cmd' || !statSync(shim).isFile()) return
      const bin = dirname(shim)
      const modules = basename(bin).toLowerCase() === '.bin' && basename(dirname(bin)).toLowerCase() === 'node_modules'
        ? dirname(bin) : resolve(bin, 'node_modules')
      input = resolve(modules, '@earendil-works/pi-coding-agent/dist/cli.js')
    } catch { return }
  }
  const permitted = (file: string) => {
    const extension = extname(file).toLowerCase()
    if (['.bat', '.cmd', '.ps1'].includes(extension)) return false
    if (process.platform !== 'win32') return true
    return localDrive(file)
      && ['.js', '.mjs', '.cjs', '.ts', '.exe'].includes(extension)
  }
  if (!permitted(input)) return
  try {
    const file = realpathSync(input)
    if (!permitted(file) || !statSync(file).isFile()) return
    return process.platform === 'win32' && file.startsWith('\\\\?\\') ? file.slice(4) : file
  } catch {}
}

export function resolvePiCli(): string {
  // 1. Explicit environment variable override
  if (process.env.PI_CLI_PATH && process.env.PI_CLI_PATH.trim()) {
    const envPath = validatedPiPath(process.env.PI_CLI_PATH.trim())
    if (!envPath) throw new Error('PI_CLI_PATH must point to a local Pi executable or JavaScript entry point')
    return envPath
  }

  // 2. Saved custom Pi path in dashboard configuration
  const custom = getCustomPiPath()
  if (custom) {
    const resolvedCustom = validatedPiPath(custom)
    if (resolvedCustom) return resolvedCustom
    console.warn('Saved Pi path is unavailable or unsupported. Select a local Pi executable or JavaScript entry point in Settings.')
  }

  // 3. User-installed Pi installation (from irm https://pi.dev/install.ps1 | iex)
  const userInstalledCandidates = [
    resolve(homedir(), '.pi/agent/bin/pi-launcher.js'),
    resolve(homedir(), '.pi/agent/bin/pi.exe'),
    resolve(homedir(), '.pi/agent/bin/pi'),
  ]
  for (const candidate of userInstalledCandidates) {
    const installed = validatedPiPath(candidate)
    if (installed) return installed
  }

  // 4. Bundled Pi coding agent candidate list
  const candidates = [
    (() => {
      try {
        const mainUrl = import.meta.resolve('@earendil-works/pi-coding-agent')
        return resolve(dirname(fileURLToPath(mainUrl)), 'cli.js')
      } catch { return '' }
    })(),
    resolve(resourcesPath, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    resolve(resourcesPath, 'server/node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    resolve(import.meta.dirname ?? '', '../../node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    resolve(import.meta.dirname ?? '', '../node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    resolve(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
    resolve(process.cwd(), '../node_modules/@earendil-works/pi-coding-agent/dist/cli.js'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0] || resolve(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
}

export function resolvePiLaunchConfig(extraArgs: string[] = []): PiLaunchConfig {
  const cliPath = resolvePiCli()
  const customSaved = getCustomPiPath()
  const isEnv = Boolean(process.env.PI_CLI_PATH && process.env.PI_CLI_PATH.trim() && cliPath === validatedPiPath(process.env.PI_CLI_PATH.trim()))
  const isCustom = Boolean(customSaved && cliPath === validatedPiPath(customSaved))
  const isInstalled = !isEnv && !isCustom && cliPath.includes('.pi') && cliPath.includes('agent')
  const source: 'env' | 'custom' | 'installed' | 'bundled' = isEnv ? 'env' : isCustom ? 'custom' : isInstalled ? 'installed' : 'bundled'

  const ext = cliPath.toLowerCase().split('.').pop() || ''
  const isScript = ['js', 'mjs', 'cjs', 'ts'].includes(ext)
  if (isScript) {
    const compatScript = resolveNode20CompatScript()
    const compatArgs = (compatScript && existsSync(compatScript)) ? ['-r', compatScript] : []
    const command = resolveNodeExecutable()
    const isElectronBinary = command === process.execPath && Boolean(process.versions.electron)
    return {
      command,
      args: [...compatArgs, cliPath, ...extraArgs],
      cliPath,
      source,
      isElectronBinary,
    }
  }

  // Target is an executable binary (e.g. pi.exe, custom compiled binary)
  return {
    command: cliPath,
    args: [...extraArgs],
    cliPath,
    source,
    isElectronBinary: false,
  }
}

export function resolveNode20CompatScript(): string {
  const candidates = [
    resolve(import.meta.dirname ?? '', 'node20-compat.cjs'),
    resolve(import.meta.dirname ?? '', '../templates/node20-compat.cjs'),
    resolve(resourcesPath, 'server/dist/node20-compat.cjs'),
    resolve(resourcesPath, 'server/templates/node20-compat.cjs'),
    resolve(process.cwd(), 'server/templates/node20-compat.cjs'),
    resolve(process.cwd(), 'server/dist/node20-compat.cjs'),
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0] || ''
}

export function resolveNodeExecutable(): string {
  // If running directly under a normal Node binary (not an Electron GUI executable)
  if (process.execPath) {
    const lower = process.execPath.toLowerCase()
    if (!lower.endsWith('foci dashboard.exe') && !lower.endsWith('electron.exe')) {
      return process.execPath
    }
  }

  if (process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === '1') return process.execPath

  // 1. Try finding 'node' via system lookup (where.exe on Windows, which on POSIX)
  try {
    const isWindows = process.platform === 'win32'
    const cmd = isWindows ? 'where.exe' : 'which'
    const output = execFileSync(cmd, ['node'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const firstLine = output.split(/\r?\n/)[0]?.trim()
    if (firstLine && existsSync(firstLine)) return firstLine
  } catch {}

  // 2. Common Windows paths for node.exe
  if (process.platform === 'win32') {
    const winCandidates = [
      resolve(process.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', 'node.exe'),
      resolve(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
      resolve(process.env.LOCALAPPDATA ?? '', 'Programs', 'node', 'node.exe'),
      resolve(process.env.APPDATA ?? '', 'nvm', 'node.exe'),
      resolve(process.env.LOCALAPPDATA ?? '', 'nvm', 'node.exe'),
    ]
    for (const candidate of winCandidates) {
      if (candidate && existsSync(candidate)) return candidate
    }
  }

  // Fallback to process.execPath
  return process.execPath
}
