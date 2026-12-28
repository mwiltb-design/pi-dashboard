import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// This file runs in its own node:test process. Isolate the module-level settings path.
const home = mkdtempSync(join(tmpdir(), 'foci-runtime-'))
process.env.HOME = process.env.USERPROFILE = home
delete process.env.PI_CLI_PATH
after(() => rmSync(home, { recursive: true, force: true }))
const {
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
