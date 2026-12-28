import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, existsSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { join, toNamespacedPath } from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

// This file runs in its own node:test process. Isolate the module-level settings path.
const home = mkdtempSync(join(tmpdir(), 'foci-runtime-'))
process.env.HOME = process.env.USERPROFILE = home
delete process.env.PI_CLI_PATH
after(() => rmSync(home, { recursive: true, force: true }))
const {
  validatedPiPath,
  resolvePiCli,
  resolvePiLaunchConfig,
  getCustomPiPath,
  setCustomPiPath,
} = await import('../src/runtime-compat.js')

test('resolvePiCli resolves Pi coding agent by default', () => {
  const previousEnv = process.env.PI_CLI_PATH
  delete process.env.PI_CLI_PATH
  setCustomPiPath(null)

  try {
    const cliPath = resolvePiCli()
    assert.ok(cliPath.length > 0, 'CLI path should not be empty')
    assert.ok(existsSync(cliPath), `CLI path ${cliPath} must exist`)

    const launch = resolvePiLaunchConfig(['--mode', 'rpc'])
    assert.ok(launch.source === 'installed' || launch.source === 'bundled')
    assert.ok(launch.args.includes('--mode'))
    assert.ok(launch.args.includes('rpc'))
  } finally {
    if (previousEnv) process.env.PI_CLI_PATH = previousEnv
  }
})

test('setCustomPiPath and getCustomPiPath persist custom path configuration', () => {
  const dummyCustomPath = join(tmpdir(), `dummy-pi-${Date.now()}.js`)
  writeFileSync(dummyCustomPath, 'console.log("custom pi")', 'utf8')

  try {
    setCustomPiPath(dummyCustomPath)
    assert.equal(getCustomPiPath(), dummyCustomPath)

    const resolved = resolvePiCli()
    assert.equal(resolved, dummyCustomPath)

    const launch = resolvePiLaunchConfig()
    assert.equal(launch.source, 'custom')
    assert.equal(launch.cliPath, dummyCustomPath)
  } finally {
    setCustomPiPath(null)
    if (existsSync(dummyCustomPath)) unlinkSync(dummyCustomPath)
  }
})

test('PI_CLI_PATH environment variable overrides custom and bundled resolutions', () => {
  const dummyEnvPath = join(tmpdir(), `dummy-env-pi-${Date.now()}.js`)
  writeFileSync(dummyEnvPath, 'console.log("env pi")', 'utf8')
  const previousEnv = process.env.PI_CLI_PATH

  try {
    process.env.PI_CLI_PATH = dummyEnvPath
    setCustomPiPath('C:/some/other/path.js')

    const resolved = resolvePiCli()
    assert.equal(resolved, dummyEnvPath)

    const launch = resolvePiLaunchConfig()
    assert.equal(launch.source, 'env')
    assert.equal(launch.cliPath, dummyEnvPath)
  } finally {
    if (previousEnv) process.env.PI_CLI_PATH = previousEnv
    else delete process.env.PI_CLI_PATH
    setCustomPiPath(null)
    if (existsSync(dummyEnvPath)) unlinkSync(dummyEnvPath)
  }
})

test('resolvePiLaunchConfig differentiates executable binaries from node scripts', () => {
  const dummyExePath = join(tmpdir(), `dummy-pi-${Date.now()}.exe`)
  writeFileSync(dummyExePath, 'fake-binary', 'utf8')

  try {
    setCustomPiPath(dummyExePath)
    const launch = resolvePiLaunchConfig(['--mode', 'rpc'])
    assert.equal(launch.command, dummyExePath)
    assert.deepEqual(launch.args, ['--mode', 'rpc'])
    assert.equal(launch.isElectronBinary, false)
  } finally {
    setCustomPiPath(null)
    if (existsSync(dummyExePath)) unlinkSync(dummyExePath)
  }
})

test('Pi launch preserves arguments and rejects batch paths and directories', () => {
  assert.equal(validatedPiPath(home), undefined)
  assert.equal(validatedPiPath('relative.js'), undefined)
  for (const ext of ['cmd', 'BAT', 'ps1']) {
    const path = join(home, 'fixture.' + ext)
    writeFileSync(path, '')
    assert.equal(validatedPiPath(path), undefined)
  }
  const path = join(home, 'Pi Ω test.js')
  writeFileSync(path, '')
  process.env.PI_CLI_PATH = path
  try {
    const args = ['two words', 'Ω', 'quote"value', 'a&b', 'trailing' + String.fromCharCode(92)]
    const launch = resolvePiLaunchConfig(args)
    assert.deepEqual(launch.args.slice(-args.length), args)
  } finally {
    delete process.env.PI_CLI_PATH
  }
})

test('Windows npm Pi paths resolve only the adjacent package entry without running a shim', { skip: process.platform !== 'win32' }, () => {
  const prefix = join(home, 'npm Ω')
  const dist = join(prefix, 'node_modules/@earendil-works/pi-coding-agent/dist')
  mkdirSync(dist, { recursive: true })
  const shim = join(prefix, 'pi.cmd')
  writeFileSync(shim, 'fixture')
  assert.equal(validatedPiPath(shim), undefined)
  const entry = join(dist, 'cli.js')
  writeFileSync(entry, '')
  assert.equal(validatedPiPath(toNamespacedPath(entry)), entry)
  const bin = join(prefix, 'node_modules/.bin')
  mkdirSync(bin)
  const localShim = join(bin, 'pi.cmd')
  writeFileSync(localShim, 'fixture')
  assert.equal(validatedPiPath(localShim), entry)
  process.env.PI_CLI_PATH = '  ' + shim + '  '
  try {
    const launch = resolvePiLaunchConfig(['--mode', 'rpc'])
    assert.equal(launch.cliPath, entry)
    assert.equal(launch.command, process.execPath)
    assert.equal(launch.source, 'env')
    assert.equal(launch.isElectronBinary, Boolean(process.versions.electron))
    assert.deepEqual(launch.args.slice(-3), [entry, '--mode', 'rpc'])
  } finally {
    delete process.env.PI_CLI_PATH
  }
})

test('Windows extended drive paths launch a fixture through the selected runtime', { skip: process.platform !== 'win32' }, () => {
  const folder = join(home, 'long Ω path', 'nested-'.repeat(17), 'nested-'.repeat(17))
  mkdirSync(folder, { recursive: true })
  const entry = join(folder, 'fixture.cjs')
  assert.ok(entry.length > 260)
  writeFileSync(entry, "process.stdout.write(process.argv[2])")
  process.env.PI_CLI_PATH = toNamespacedPath(entry)
  try {
    const launch = resolvePiLaunchConfig(['fixture OK'])
    assert.equal(launch.cliPath, entry)
    assert.equal(launch.command, process.execPath)
    const output = execFileSync(launch.command, launch.args, {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    assert.equal(output, 'fixture OK')
  } finally {
    delete process.env.PI_CLI_PATH
  }
})
