import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { test } from 'node:test'
import dashboardWorkers from '../extensions/dashboard-workers.js'

interface RegisteredTool {
  name: string
  label: string
  description: string
  parameters: any
  execute: (toolCallId: string, params: any, signal?: AbortSignal) => Promise<{
    content: Array<{ type: string; text: string }>
    details: Record<string, unknown>
    isError: boolean
  }>
}

async function withMockDashboardServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: any) => void | Promise<void>,
  fn: (tools: Map<string, RegisteredTool>, port: number) => Promise<void>,
  opts?: { requestTimeoutMs?: number; pollMs?: number },
): Promise<void> {
  const token = 'test-internal-worker-token'
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      if (req.headers['x-pi-dashboard-worker-token'] !== token) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'Not found' }))
        return
      }
      let body: any = undefined
      if (chunks.length > 0) {
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
      }
      void handler(req, res, body)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to bind mock server')

  const prevToken = process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN
  const prevPort = process.env.PORT
  const prevTimeout = process.env.PI_DASHBOARD_WORKER_REQUEST_TIMEOUT_MS
  const prevPoll = process.env.PI_DASHBOARD_WORKER_POLL_MS

  process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN = token
  process.env.PORT = String(address.port)
  process.env.PI_DASHBOARD_WORKER_REQUEST_TIMEOUT_MS = String(opts?.requestTimeoutMs ?? 300)
  process.env.PI_DASHBOARD_WORKER_POLL_MS = String(opts?.pollMs ?? 25)

  const tools = new Map<string, RegisteredTool>()
  dashboardWorkers({
    registerTool(tool: RegisteredTool) {
      tools.set(tool.name, tool)
    },
  } as any)

  try {
    await fn(tools, address.port)
  } finally {
    if (prevToken === undefined) delete process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN
    else process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN = prevToken
    if (prevPort === undefined) delete process.env.PORT
    else process.env.PORT = prevPort
    if (prevTimeout === undefined) delete process.env.PI_DASHBOARD_WORKER_REQUEST_TIMEOUT_MS
    else process.env.PI_DASHBOARD_WORKER_REQUEST_TIMEOUT_MS = prevTimeout
    if (prevPoll === undefined) delete process.env.PI_DASHBOARD_WORKER_POLL_MS
    else process.env.PI_DASHBOARD_WORKER_POLL_MS = prevPoll
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('dashboardWorkers registers worker delegation, continuation, and status tools when token is present', () => {
  process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN = 'mock-token'
  const tools: Array<{ name: string; label: string; description: string; parameters: any }> = []
  const mockPi = {
    registerTool(tool: any) {
      tools.push(tool)
    },
  }

  dashboardWorkers(mockPi as any)

  assert.equal(tools.length, 7)
  assert.equal(tools[0].name, 'dashboard_delegate_worker')
  assert.equal(tools[0].parameters.properties.model, undefined)
  assert.ok(tools[0].parameters.properties.tier)
  assert.ok(tools[0].parameters.properties.complexity)
  assert.equal(tools[1].name, 'dashboard_continue_worker_task')
  assert.equal(tools[2].name, 'dashboard_get_worker_task')
  assert.equal(tools[3].name, 'dashboard_publish_plan')
  assert.equal(tools[4].name, 'dashboard_get_plan')
  assert.equal(tools[5].name, 'dashboard_evaluate_plan_step')
  assert.equal(tools[6].name, 'dashboard_amend_plan')
})

test('dashboardWorkers does nothing when token is empty', () => {
  process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN = ''
  const tools: any[] = []
  const mockPi = {
    registerTool(tool: any) {
      tools.push(tool)
    },
  }

  dashboardWorkers(mockPi as any)

  assert.equal(tools.length, 0)
})

test('dashboard_delegate_worker recovers task by submissionId when POST response is delayed/lost even if task already completed', async () => {
  let postCount = 0
  const tasksBySub = new Map<string, any>()
  const tasksById = new Map<string, any>()

  await withMockDashboardServer(
    (req, res, body) => {
      if (req.method === 'POST' && req.url === '/internal/workers/tasks') {
        postCount++
        // Accept and immediately complete the task, but intentionally stall HTTP response past client timeout
        const task = {
          id: 'task-fast-123',
          submissionId: body.submissionId,
          status: 'completed',
          result: 'Fast Codex result',
          resultTruncated: false,
          changedFiles: [],
          bounds: { timeoutMs: 180_000 },
        }
        tasksBySub.set(body.submissionId, task)
        tasksById.set(task.id, task)
        // Do not reply (simulates lost/stalled POST response)
        return
      }
      if (req.method === 'GET' && req.url?.startsWith('/internal/workers/tasks/by-submission/')) {
        const subId = decodeURIComponent(req.url.slice('/internal/workers/tasks/by-submission/'.length))
        const found = tasksBySub.get(subId)
        res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' })
        res.end(JSON.stringify(found ?? { error: 'Worker task not found' }))
        return
      }
      res.writeHead(404)
      res.end()
    },
    async (tools) => {
      const delegate = tools.get('dashboard_delegate_worker')!
      const result = await delegate.execute('call-sub-fast-1', {
        providerId: 'codex-cli',
        mode: 'research',
        prompt: 'quick check',
      })
      assert.equal(postCount, 1, 'must not submit duplicate POST requests')
      assert.equal(result.isError, false)
      assert.equal(result.details.taskId, 'task-fast-123')
      assert.equal(result.details.status, 'completed')
      assert.equal(result.details.recovered, true)
      assert.equal(result.details.result, 'Fast Codex result')
    },
    { requestTimeoutMs: 120, pollMs: 20 },
  )
})

test('dashboard_delegate_worker polls long-running task with >64KB payload to completion', async () => {
  let pollCount = 0
  const largeResult = 'x'.repeat(60 * 1024)
  const task: any = {
    id: 'task-long-456',
    submissionId: 'call-long-1',
    status: 'queued',
    bounds: { timeoutMs: 180_000 },
    changedFiles: [],
  }

  await withMockDashboardServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/internal/workers/tasks') {
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify(task))
        return
      }
      if (req.method === 'GET' && req.url === '/internal/workers/tasks/task-long-456') {
        pollCount++
        if (pollCount === 1) task.status = 'running'
        else if (pollCount >= 3) {
          task.status = 'completed'
          task.result = largeResult
          // Duplicated in runs[] just like real WorkerCoordinator records (total JSON > 120 KB)
          task.runs = [{ id: 'run-1', status: 'completed', result: largeResult, changedFiles: [] }]
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(task))
        return
      }
      res.writeHead(404)
      res.end()
    },
    async (tools) => {
      const delegate = tools.get('dashboard_delegate_worker')!
      const result = await delegate.execute('call-long-1', {
        providerId: 'antigravity-cli',
        mode: 'research',
        prompt: 'long task',
      })
      assert.equal(result.isError, false)
      assert.equal(result.details.taskId, 'task-long-456')
      assert.equal(result.details.status, 'completed')
      assert.equal(result.details.result, largeResult)
      assert.ok(pollCount >= 3)
    },
    { requestTimeoutMs: 500, pollMs: 15 },
  )
})

test('dashboard_delegate_worker distinguishes genuine worker runtime timeout from request timeout', async () => {
  const task: any = {
    id: 'task-runtime-timeout-789',
    submissionId: 'call-timeout-1',
    status: 'running',
    bounds: { timeoutMs: 180_000 },
    changedFiles: [],
  }

  await withMockDashboardServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/internal/workers/tasks') {
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify(task))
        return
      }
      if (req.method === 'GET' && req.url === '/internal/workers/tasks/task-runtime-timeout-789') {
        task.status = 'timed-out'
        task.error = 'Worker runtime limit reached.'
        task.cleanupOutcome = 'owned process tree stopped'
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(task))
        return
      }
      res.writeHead(404)
      res.end()
    },
    async (tools) => {
      const delegate = tools.get('dashboard_delegate_worker')!
      const result = await delegate.execute('call-timeout-1', {
        providerId: 'antigravity-cli',
        mode: 'research',
        prompt: 'exceeds runtime bound',
      })
      assert.equal(result.isError, true)
      assert.equal(result.details.taskId, 'task-runtime-timeout-789')
      assert.equal(result.details.status, 'timed-out')
      assert.equal(result.details.failureKind, 'worker_runtime_timeout')
      assert.equal(result.details.cleanupOutcome, 'owned process tree stopped')
    },
    { requestTimeoutMs: 500, pollMs: 15 },
  )
})

test('dashboard_delegate_worker returns submission_uncertain on unrecoverable POST timeout and dashboard_get_worker_task recovers via submissionId later', async () => {
  let taskAvailableLater = false

  await withMockDashboardServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/internal/workers/tasks') {
        // Stall response so client times out
        return
      }
      if (req.method === 'GET' && req.url?.startsWith('/internal/workers/tasks/by-submission/')) {
        if (!taskAvailableLater) {
          res.writeHead(503, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'Supervisor restarting' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          id: 'task-recovered-later',
          submissionId: 'call-uncertain-1',
          status: 'completed',
          result: 'Recovered after supervisor reconnect',
          changedFiles: [],
        }))
        return
      }
      if (req.method === 'GET' && req.url === '/internal/workers/tasks/call-uncertain-1') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'Worker task not found' }))
        return
      }
      res.writeHead(404)
      res.end()
    },
    async (tools) => {
      const delegate = tools.get('dashboard_delegate_worker')!
      const uncertain = await delegate.execute('call-uncertain-1', {
        providerId: 'antigravity-cli',
        mode: 'implement',
        prompt: 'do not duplicate',
      })
      assert.equal(uncertain.isError, true)
      assert.equal(uncertain.details.status, 'submission_uncertain')
      assert.equal(uncertain.details.failureKind, 'request_timeout')
      assert.equal(uncertain.details.submissionId, 'call-uncertain-1')
      assert.equal(uncertain.details.recoverable, true)

      // Later, supervisor is back and caller polls using the submissionId
      taskAvailableLater = true
      const getTask = tools.get('dashboard_get_worker_task')!
      const recovered = await getTask.execute('call-poll-1', { taskId: 'call-uncertain-1', waitSeconds: 0 })
      assert.equal(recovered.isError, false)
      assert.equal(recovered.details.taskId, 'task-recovered-later')
      assert.equal(recovered.details.status, 'completed')
      assert.equal(recovered.details.result, 'Recovered after supervisor reconnect')
    },
    { requestTimeoutMs: 100, pollMs: 15 },
  )
})

test('dashboard_delegate_worker handles caller AbortSignal cleanly while preserving taskId', async () => {
  await withMockDashboardServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/internal/workers/tasks') {
        res.writeHead(202, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'task-abort-1', status: 'running', bounds: { timeoutMs: 180_000 }, changedFiles: [] }))
        return
      }
      if (req.method === 'GET' && req.url === '/internal/workers/tasks/task-abort-1') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'task-abort-1', status: 'running', bounds: { timeoutMs: 180_000 }, changedFiles: [] }))
        return
      }
      res.writeHead(404)
      res.end()
    },
    async (tools) => {
      const delegate = tools.get('dashboard_delegate_worker')!
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 35)
      const result = await delegate.execute('call-abort-1', {
        providerId: 'sub-pi',
        mode: 'research',
        prompt: 'cancelled wait',
      }, controller.signal)
      assert.equal(result.isError, false)
      assert.equal(result.details.taskId, 'task-abort-1')
      assert.equal(result.details.status, 'still_running')
      assert.equal(result.details.failureKind, 'caller_cancelled')
    },
    { requestTimeoutMs: 500, pollMs: 20 },
  )
})

test('Pi can override the budget for delegation and continuation', async () => {
  const received: number[] = []
  await withMockDashboardServer((req,res,body) => {
    received.push(body.bounds?.turnLimit ?? body.turnLimit)
    res.writeHead(200, { 'content-type':'application/json' })
    res.end(JSON.stringify({id:'test',status:'completed',providerId:'sub-pi',bounds:{turnLimit:received.at(-1)}}))
  }, async tools => {
    const start = tools.get('dashboard_delegate_worker')!
    const resume = tools.get('dashboard_continue_worker_task')!
    assert.equal(start.parameters.properties.bounds.properties.turnLimit.maximum,90)
    assert.equal(resume.parameters.properties.turnLimit.maximum,90)
    await start.execute('new',{providerId:'sub-pi',prompt:'plan',mode:'research',complexity:'routine',bounds:{turnLimit:45}})
    await resume.execute('again',{taskId:'test',prompt:'complete',turnLimit:75})
    assert.deepEqual(received,[45,75])
  })
})
