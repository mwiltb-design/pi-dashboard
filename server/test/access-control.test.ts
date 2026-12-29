import assert from 'node:assert/strict'
import { ServerResponse, IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { DashboardAuth, passwordRecord } from '../src/auth.js'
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

test('HTTPS cookie attributes require an exact authority including non-default ports', async () => {
  const auth = new DashboardAuth('fixture')
  for (const host of [undefined, '', 'desktop.ts.net/', 'desktop.ts.net:444', 'DESKTOP.ts.net:443', 'desktop.ts.net']) {
    const response = new ServerResponse(new IncomingMessage(new Socket()))
    assert.ok(await auth.login({ headers: { origin: 'https://desktop.ts.net', host } }, response, 'fixture'))
    assert.equal(String(response.getHeader('set-cookie')).includes('; Secure'), host === 'DESKTOP.ts.net:443' || host === 'desktop.ts.net')
  }
})

test('hashed logins retain equivalent records, limit pending work and reject rotation in flight', async () => {
  const record = passwordRecord('fixture')
  const auth = new DashboardAuth(record)
  const response = () => new ServerResponse(new IncomingMessage(new Socket()))
  const request = { headers: {} }
  const first = response()
  assert.ok(await auth.login(request, first, 'fixture'))
  const session = { headers: { cookie: String(first.getHeader('set-cookie')).split(';')[0] } }
  auth.setToken({ ...record })
  assert.ok(auth.authenticate(session))
  const pending = [auth.login(request, response(), 'fixture'), auth.login(request, response(), 'fixture')]
  assert.ok(auth.busy)
  assert.equal(await auth.login(request, response(), 'fixture'), false)
  auth.setToken(passwordRecord('replacement'))
  assert.deepEqual(await Promise.all(pending), [false, false])
  assert.equal(auth.busy, false)
  assert.equal(auth.authenticate(session), false)
})

test('HTTPS cookie protection handles host casing and an explicit default origin port', async () => {
  const auth = new DashboardAuth('fixture')
  const response = new ServerResponse(new IncomingMessage(new Socket()))
  await auth.login({ headers: { host: 'fixture.example.ts.net', origin: 'https://Fixture.Example.ts.net:443' } }, response, 'fixture')
  assert.match(String(response.getHeader('set-cookie')), /; Secure/)
})
