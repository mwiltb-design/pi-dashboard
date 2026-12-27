import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'
import { PiRpcProcess } from '../src/pi-rpc.js'

test('bundled Pi loads dashboard tools and accepts worker RPC without credentials', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'Foci Ω '))
  const output = join(home, 'tools.json')
  const cli = fileURLToPath(new URL('cli.js', import.meta.resolve('@earendil-works/pi-coding-agent')))
  const extension = fileURLToPath(new URL('../extensions/dashboard-runtime-info.ts', import.meta.url))
  const rpc = new PiRpcProcess({
    cwd: home,
    command: process.execPath,
    args: [cli, '--mode', 'rpc', '--no-session', '--no-extensions', '--extension', extension,
      '--no-skills', '--no-mcp', '--no-context-files', '--name', 'Foci test'],
  })
  const original = process.env
  t.after(async () => {
    process.env = original
    await rpc.stop()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  // PiRpcProcess inherits its environment. Only pass OS essentials to the child.
  process.env = {
    ...Object.fromEntries(Object.entries(original).filter(([key]) => /^(path|systemroot|comspec|windir|pathext)$/i.test(key))),
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMP: home, TEMP: home,
    PI_CLI_PATH: cli, PI_CODING_AGENT_DIR: home, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1',
    PI_DASHBOARD_RUNTIME_INFO_PATH: output, AWS_EC2_METADATA_DISABLED: 'true',
  }
  await rpc.start()
  process.env = original
  const state = await rpc.request({ type: 'get_state' })
  assert.equal(state.success, true)
  assert.equal((state.data as { isStreaming: boolean }).isStreaming, false)
  const { tools } = JSON.parse(await readFile(output, 'utf8'))
  assert.ok(tools.some((tool: { name: string }) => tool.name === 'dashboard_project_status'))
  const models = await rpc.request({ type: 'get_available_models' })
  assert.ok(Array.isArray((models.data as { models: unknown[] }).models))
  assert.equal((await rpc.request({ type: 'abort' })).success, true)
  await rpc.stop()
  assert.equal(rpc.running, false)
})

test('WebSocket transport delivers dashboard JSON on loopback', { timeout: 5000 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  t.after(() => {
    for (const socket of server.clients) socket.terminate()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  server.on('connection', socket => socket.send(JSON.stringify({ type: 'ready' })))
  const client = new WebSocket('ws://127.0.0.1:' + address.port)
  t.after(() => client.terminate())
  const [message] = await once(client, 'message')
  assert.deepEqual(JSON.parse(message.toString()), { type: 'ready' })
})
