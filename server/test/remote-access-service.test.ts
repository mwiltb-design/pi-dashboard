import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RemoteAccessService } from '../src/remote-access-service.js'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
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
