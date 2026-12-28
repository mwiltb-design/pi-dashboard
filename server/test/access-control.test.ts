import assert from 'node:assert/strict'
import { ServerResponse, IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { DashboardAuth } from '../src/auth.js'
import { resolveExecutable } from '../src/process-control.js'

test('rotating or clearing credentials revokes existing dashboard sessions', async () => {
  const auth = new DashboardAuth('fixture')
  const response = new ServerResponse(new IncomingMessage(new Socket()))
  assert.equal(await auth.login({ headers: {} }, response, 'invalid'), false)
  assert.equal(await auth.login({ headers: {} }, response, 'fixture'), true)
  const request = { headers: { cookie: String(response.getHeader('set-cookie')).split(';')[0] } }
  assert.equal(auth.authenticate(request), true)
  auth.setToken('fixture')
  assert.equal(auth.authenticate(request), true)
  auth.setToken('replacement')
  assert.equal(auth.authenticate(request), false)
  auth.setToken(undefined)
  auth.setToken('fixture')
  assert.equal(auth.authenticate(request), false)
  assert.equal(auth.authenticate({ headers: { cookie: 'pi_dashboard_session=%' } }), false)
})

test('executable lookup rejects paths and shell syntax before discovery', () => {
  for (const value of ['../tool', 'name & arg', 'a|b', 'x"y', '-option', 'C:\\tool.exe']) {
    assert.throws(() => resolveExecutable(value), /executable name/)
  }
})

test('browser origins must match configured scheme, hostname and port', () => {
  const auth = new DashboardAuth()
  const allowed = new Set(['http://127.0.0.1:4317', 'https://fixture.example:8443'])
  for (const origin of allowed) assert.ok(auth.originAllowed({ headers: { origin } }, allowed))
  for (const origin of [undefined, 'null', 'http://localhost:4317', 'http://127.0.0.1:4500', 'http://fixture.example:8443']) {
    assert.equal(auth.originAllowed({ headers: { origin } }, allowed), false)
  }
})
