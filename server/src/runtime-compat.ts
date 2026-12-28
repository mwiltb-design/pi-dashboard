import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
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

export function resolvePiCli(): string {
  // 1. Explicit environment variable override
  if (process.env.PI_CLI_PATH && process.env.PI_CLI_PATH.trim()) {
    const envPath = resolve(process.env.PI_CLI_PATH.trim())
    if (existsSync(envPath)) return envPath
  }

  // 2. Saved custom Pi path in dashboard configuration
  const custom = getCustomPiPath()
  if (custom) {
    const resolvedCustom = resolve(custom)
    if (existsSync(resolvedCustom)) return resolvedCustom
  }

  // 3. User-installed Pi installation (from irm https://pi.dev/install.ps1 | iex)
  const userInstalledCandidates = [
    resolve(homedir(), '.pi/agent/bin/pi-launcher.js'),
    resolve(homedir(), '.pi/agent/bin/pi.cmd'),
    resolve(homedir(), '.pi/agent/bin/pi'),
  ]
  for (const candidate of userInstalledCandidates) {
    if (existsSync(candidate)) return candidate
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
  const isEnv = Boolean(process.env.PI_CLI_PATH && process.env.PI_CLI_PATH.trim() && cliPath === resolve(process.env.PI_CLI_PATH.trim()))
  const isCustom = Boolean(customSaved && cliPath === resolve(customSaved))
  const isInstalled = !isEnv && !isCustom && cliPath.includes('.pi') && cliPath.includes('agent')
  const source: 'env' | 'custom' | 'installed' | 'bundled' = isEnv ? 'env' : isCustom ? 'custom' : isInstalled ? 'installed' : 'bundled'

  const ext = cliPath.toLowerCase().split('.').pop() || ''
  const isCmdOrBat = process.platform === 'win32' && (ext === 'cmd' || ext === 'bat')
  if (isCmdOrBat) {
    return {
      command: process.env.COMSPEC || 'cmd.exe',
      args: ['/d', '/s', '/c', cliPath, ...extraArgs],
      cliPath,
      source,
      isElectronBinary: false,
    }
  }

  const isScript = ['js', 'mjs', 'cjs', 'ts'].includes(ext)
  if (isScript) {
    const compatScript = resolveNode20CompatScript()
    const compatArgs = (compatScript && existsSync(compatScript)) ? ['-r', compatScript] : []
    const command = resolveNodeExecutable()
    const isElectronBinary = command === process.execPath && !command.toLowerCase().endsWith('node.exe') && !command.toLowerCase().endsWith('node')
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
