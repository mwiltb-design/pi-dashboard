import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RemoteAccessService } from '../src/remote-access-service.js'
import promises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import fs, { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('RemoteAccessService: local-only defaults', async () => {
  const origToken = process.env.PI_DASHBOARD_AUTH_TOKEN
  const origOrigins = process.env.PI_DASHBOARD_ALLOWED_ORIGINS
  const origHosts = process.env.DASHBOARD_ALLOWED_HOSTS
  delete process.env.PI_DASHBOARD_AUTH_TOKEN
  delete process.env.PI_DASHBOARD_ALLOWED_ORIGINS
  delete process.env.DASHBOARD_ALLOWED_HOSTS

  const tempDir = mkdtempSync(join(tmpdir(), 'remote-test-'))
  try {
    const configPath = join(tempDir, 'remote-access.json')
    const service = new RemoteAccessService(configPath)
    const state = service.get()

    assert.equal(state.enabled, false)
    assert.equal(state.tokenConfigured, false)
    assert.match(state.serveCommand, /tailscale serve --bg --https=8443 http:\/\/127\.0\.0\.1:4317/)
    assert.equal(service.getToken(), undefined)
    assert.equal(service.getAllowedOrigin(), undefined)
    assert.equal(service.getTailnetHost(), undefined)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('RemoteAccessService: configure tailnet host and password', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'remote-test-'))
  try {
    const configPath = join(tempDir, 'remote-access.json')
    const service = new RemoteAccessService(configPath)

    const updated = await service.update({
      enabled: true,
      tailnetHost: 'my-desktop.tailnet.ts.net',
      httpsPort: 8443,
      password: 'MySecretPassword123!',
    })

    assert.equal(updated.enabled, true)
    assert.equal(updated.tokenConfigured, true)
    assert.ok(service.getToken()?.digest)
    assert.ok(!readFileSync(configPath, 'utf8').includes('MySecretPassword123!'))
    assert.deepEqual(new RemoteAccessService(configPath).getToken(), service.getToken())
    assert.equal(service.getAllowedOrigin(), 'https://my-desktop.tailnet.ts.net:8443')
    assert.equal(service.getTailnetHost(), 'my-desktop.tailnet.ts.net')
    assert.match(updated.serveCommand, /tailscale serve --bg --https=8443 http:\/\/127\.0\.0\.1:4317/)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('RemoteAccessService: clean URL input and trim hosts', async () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'remote-test-'))
  try {
    const configPath = join(tempDir, 'remote-access.json')
    const service = new RemoteAccessService(configPath)

    await service.update({
      enabled: true,
      tailnetHost: 'https://My-PC.Tailnet.TS.NET:8443/extra',
      httpsPort: 8443,
      password: '  trimmed-pass  ',
    })

    assert.equal(service.getTailnetHost(), 'my-pc.tailnet.ts.net')
    assert.ok(service.getToken()?.digest)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('legacy secrets migrate once and remote updates fail atomically', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'remote-settings-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  writeFileSync(path, JSON.stringify({ enabled: true, tailnetHost: 'example.test.ts.net', httpsPort: 443, authToken: 'legacy-fixture' }))
  const service = new RemoteAccessService(path)
  await service.migrateCredentials()
  const saved = readFileSync(path, 'utf8')
  assert.ok(!saved.includes('legacy-fixture'))
  assert.equal(Boolean(JSON.parse(saved).enabled), false, 'older versions must not enable passwordless remote access')
  assert.equal(JSON.parse(saved).remoteEnabled, true)
  assert.equal(service.getAllowedOrigin(), 'https://example.test.ts.net')
  await assert.rejects(service.update({ password: ' ' }), /requires a password/)
  await assert.rejects(service.update({ tailnetHost: 'outside.example' }), /Tailscale hostname/)
  await assert.rejects(service.update({ httpsPort: 65536 }), /HTTPS port/)
  assert.equal(readFileSync(path, 'utf8'), saved)
  const restored = new RemoteAccessService(path)
  assert.deepEqual(restored.getToken(), service.getToken())
  assert.equal(restored.getAllowedOrigin(), service.getAllowedOrigin())
  await restored.update({ enabled: false })
  assert.equal(restored.getAllowedOrigin(), undefined)
})

test('passwordless legacy remote configuration starts disabled', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'remote-disabled-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  writeFileSync(path, JSON.stringify({ enabled: true, tailnetHost: 'example.test.ts.net' }))
  const service = new RemoteAccessService(path)
  assert.equal(service.get().enabled, false)
  await assert.rejects(service.update({ enabled: true }), /requires a password/)
})

test('unreadable settings fail closed and leave the source file intact', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'remote-invalid-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  writeFileSync(path, '{')
  assert.throws(() => new RemoteAccessService(path), /Restore a valid settings file/)
  assert.equal(readFileSync(path, 'utf8'), '{')
})

test('invalid settings cannot silently discard authentication or change the saved profile', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'remote-types-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  const service = await RemoteAccessService.open(path)
  await service.update({ password: 'fixture' })
  const original = readFileSync(path, 'utf8')
  for (const input of [{ enabled: 'false' }, { password: 1 }, { tailnetHost: [] }]) {
    await assert.rejects(service.update(input), /Invalid remote access settings/)
  }
  assert.equal(readFileSync(path, 'utf8'), original)
  for (const invalid of [[], { authToken: 1 }, { passwordRecord: { salt: ['a'.repeat(32)], digest: 'b'.repeat(64) } }]) {
    writeFileSync(path, JSON.stringify(invalid))
    await assert.rejects(RemoteAccessService.open(path), /Restore a valid settings file/)
  }
})

test('startup retries transient read locks without losing the protected profile', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'remote-locked-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  writeFileSync(path, JSON.stringify({ authToken: 'fixture' }))
  const read = fs.readFileSync
  let attempts = 0
  t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof read>) => {
    if (args[0] === path && ++attempts === 1) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    return read(...args)
  })
  syncBuiltinESMExports()
  try {
    const service = await RemoteAccessService.open(path)
    assert.equal(attempts, 2)
    assert.ok(service.getToken())
    await service.migrateCredentials()
    assert.equal((await RemoteAccessService.open(path)).getToken()?.digest, service.getToken()?.digest)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('a failed migration preserves the legacy file, disables remote access and permits retry', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'migration-retry-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  const legacy = JSON.stringify({ enabled: true, authToken: 'fixture', tailnetHost: 'fixture.example.ts.net' })
  writeFileSync(path, legacy)
  const service = await RemoteAccessService.open(path)
  t.mock.method(promises, 'rename', async () => { throw Object.assign(new Error('fixture'), { code: 'EPERM' }) })
  syncBuiltinESMExports()
  try {
    await service.migrateCredentials()
    assert.equal(service.getAllowedOrigin(), undefined)
    assert.ok(service.getToken())
    assert.equal(readFileSync(path, 'utf8'), legacy)
    assert.deepEqual(fs.readdirSync(folder), ['remote-access.json'])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
  await service.migrateCredentials()
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(saved.remoteEnabled, false)
  assert.equal(saved.authToken, undefined)
  assert.equal(saved.passwordRecord.digest, service.getToken()?.digest)
})

test('legacy port metadata preserves authentication but requires explicit remote reconfiguration', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'legacy-port-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  for (const httpsPort of [0, '8443', 70000, 3.5, null]) {
    writeFileSync(path, JSON.stringify({ enabled: true, tailnetHost: 'fixture.example.ts.net', authToken: 'fixture', httpsPort }))
    const service = await RemoteAccessService.open(path)
    assert.ok(service.getToken())
    assert.equal(service.get().httpsPort, 8443)
    assert.equal(service.get().enabled, false)
    await service.migrateCredentials()
    assert.equal((await RemoteAccessService.open(path)).getAllowedOrigin(), undefined)
  }
  writeFileSync(path, JSON.stringify({ remoteEnabled: true, tailnetHost: 'fixture.example.ts.net' }))
  assert.equal((await RemoteAccessService.open(path)).get().enabled, false)
})

test('mixed profiles retain the saved verifier and retry a transient migration write automatically', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mixed-profile-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  const first = await RemoteAccessService.open(path)
  await first.update({ enabled: true, tailnetHost: 'fixture.example.ts.net', password: 'new fixture' })
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...saved, authToken: 'old fixture' }))
  const service = await RemoteAccessService.open(path)
  const write = fs.writeFileSync
  let writes = 0
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    if (++writes === 1) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    return write(...args)
  })
  syncBuiltinESMExports()
  try {
    await service.migrateCredentials()
    assert.equal(writes, 2)
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), saved)
    assert.equal(service.getAllowedOrigin(), first.getAllowedOrigin())
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test('pasted URLs preserve explicit ports and invalid or conflicting settings leave the profile unchanged', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'host-port-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const path = join(folder, 'remote-access.json')
  const service = await RemoteAccessService.open(path)
  const result = await service.update({ enabled: true, password: 'fixture', tailnetHost: 'https://Fixture.Example.ts.net:443/project' })
  assert.equal(result.httpsPort, 443)
  assert.equal(result.allowedOrigin, 'https://fixture.example.ts.net')
  const original = readFileSync(path, 'utf8')
  for (const tailnetHost of ['https://', '///fixture.example.ts.net', 'fixture.example.ts.net:0', 'fixture.example.ts.net:8443', 'not a host', 'other@fixture.example.ts.net', 'fixture-.example.ts.net']) {
    await assert.rejects(service.update({ tailnetHost, httpsPort: 443 }), /hostname|port/)
  }
  for (const value of [null, [], 'invalid']) {
    await assert.rejects(service.update(value as never), /Invalid remote access settings/)
  }
  assert.equal(readFileSync(path, 'utf8'), original)
})

test('disabled profiles reject unrelated hosts and HTTP ports without changing saved settings', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'disabled-host-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'remote-access.json')
  const service = await RemoteAccessService.open(path)
  await service.update({ enabled: false, tailnetHost: 'fixture.example.ts.net', httpsPort: 8443 })
  const original = readFileSync(path, 'utf8')
  for (const tailnetHost of ['localhost', 'outside.example', 'bad-.example.ts.net', 'http://fixture.example.ts.net:4317']) {
    await assert.rejects(service.update({ tailnetHost }), /hostname|port/)
  }
  assert.equal(readFileSync(path, 'utf8'), original)
  assert.equal(service.get().httpsPort, 8443)
  assert.equal((await service.update({ tailnetHost: '' })).tailnetHost, '')
})

test('legacy invalid hosts disable remote access with a credential-free warning', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'legacy-host-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'remote-access.json')
  const warn = t.mock.method(console, 'warn', () => {})
  const profile = { enabled: true, authToken: 'fixture-secret', tailnetHost: 'outside.example' }
  writeFileSync(path, JSON.stringify(profile))
  const service = await RemoteAccessService.open(path)
  assert.equal(service.get().enabled, false)
  assert.ok(service.getToken())
  assert.equal(warn.mock.callCount(), 1)
  const message = String(warn.mock.calls[0].arguments)
  assert.match(message, /hostname/)
  assert.doesNotMatch(message, /fixture-secret|outside.example/)
  writeFileSync(path, JSON.stringify({ ...profile, tailnetHost: 'Fixture.Example.TS.NET' }))
  assert.equal((await RemoteAccessService.open(path)).getTailnetHost(), 'fixture.example.ts.net')
})

test('settings updates retry temporary file locks while keeping one writer', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'update-retry-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'remote-access.json')
  const service = await RemoteAccessService.open(path)
  const write = fs.writeFileSync
  let attempts = 0
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    if (++attempts === 1) throw Object.assign(new Error('locked'), { code: 'EBUSY' })
    return write(...args)
  })
  syncBuiltinESMExports()
  try {
    const pending = service.update({ httpsPort: 9443 })
    await assert.rejects(service.update({ httpsPort: 443 }), /in progress/)
    assert.equal((await pending).httpsPort, 9443)
    assert.equal(attempts, 2)
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).httpsPort, 9443)
    assert.deepEqual(fs.readdirSync(folder), ['remote-access.json'])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})
