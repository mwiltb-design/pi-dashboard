import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Agent, request as httpRequest } from 'node:http'
import { Type } from '@sinclair/typebox'

function getToken(): string {
  return process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN ?? ''
}

function getPort(): number {
  return Number(process.env.PORT ?? 4317)
}

const MAX_RESPONSE_BYTES = 512 * 1024
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000
const POLL_MS = 2_000
const MAX_DELEGATE_WAIT_MS = 31 * 60_000
const CLEANUP_GRACE_MS = 30_000
const MAX_CONSECUTIVE_POLL_FAILURES = 5
const RECOVERY_RETRY_DELAYS_MS = [0, 400, 1_200]

export type WorkerRequestErrorKind = 'request_timeout' | 'caller_cancelled' | 'network_error' | 'http_error' | 'response_too_large' | 'invalid_response'

class WorkerRequestError extends Error {
  constructor(
    message: string,
    readonly kind: WorkerRequestErrorKind,
    readonly statusCode?: number,
  ) {
    super(message)
    this.name = 'WorkerRequestError'
  }
}

const httpAgent = new Agent({
  keepAlive: true,
  maxSockets: 10,
  keepAliveMsecs: 10_000,
})

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new WorkerRequestError('Caller cancelled the worker wait', 'caller_cancelled'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new WorkerRequestError('Caller cancelled the worker wait', 'caller_cancelled'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function request(
  method: string,
  path: string,
  body?: unknown,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<Record<string, unknown>> {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body))
  const timeoutMs = options?.timeoutMs ?? Number(process.env.PI_DASHBOARD_WORKER_REQUEST_TIMEOUT_MS ?? DEFAULT_REQUEST_TIMEOUT_MS)
  const signal = options?.signal

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new WorkerRequestError('Caller cancelled the worker request', 'caller_cancelled'))
      return
    }
    let settled = false
    const finish = (error?: Error, value?: Record<string, unknown>) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value as Record<string, unknown>)
    }

    const req = httpRequest({
      agent: httpAgent,
      host: '127.0.0.1',
      port: getPort(),
      method,
      path,
      headers: {
        'x-pi-dashboard-worker-token': getToken(),
        'content-type': 'application/json',
        'content-length': String(payload.length),
      },
      timeout: timeoutMs,
    }, (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy(new WorkerRequestError('Worker response is too large', 'response_too_large'))
        } else {
          chunks.push(chunk)
        }
      })
      response.on('error', (err) => finish(err instanceof WorkerRequestError ? err : new WorkerRequestError(err.message || 'Worker response failed', 'network_error')))
      response.on('end', () => {
        let parsed: Record<string, unknown>
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        } catch {
          finish(new WorkerRequestError('Dashboard returned an invalid worker response', 'invalid_response', response.statusCode))
          return
        }
        const statusCode = response.statusCode ?? 500
        if (statusCode >= 400) {
          const message = typeof parsed.error === 'string' ? parsed.error : 'Worker request failed'
          finish(new WorkerRequestError(message, statusCode === 504 ? 'request_timeout' : 'http_error', statusCode))
        } else {
          finish(undefined, parsed)
        }
      })
    })

    const onAbort = () => {
      req.destroy(new WorkerRequestError('Caller cancelled the worker request', 'caller_cancelled'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    req.on('timeout', () => req.destroy(new WorkerRequestError('Worker request timed out', 'request_timeout')))
    req.on('error', (err) => finish(err instanceof WorkerRequestError ? err : new WorkerRequestError(err.message || 'Worker request failed', 'network_error')))
    req.end(payload)
  })
}

async function recoverTaskBySubmissionId(
  submissionId: string,
  signal?: AbortSignal,
): Promise<{ task?: Record<string, unknown>; lookupError?: WorkerRequestError }> {
  let lastError: WorkerRequestError | undefined
  for (const delayMs of RECOVERY_RETRY_DELAYS_MS) {
    if (delayMs > 0) {
      try {
        await sleep(delayMs, signal)
      } catch (err) {
        return { lookupError: err instanceof WorkerRequestError ? err : new WorkerRequestError('Caller cancelled recovery lookup', 'caller_cancelled') }
      }
    }
    try {
      const task = await request('GET', `/internal/workers/tasks/by-submission/${encodeURIComponent(submissionId)}`, undefined, {
        timeoutMs: 15_000,
        signal,
      })
      if (task && task.id) return { task }
    } catch (err) {
      const wrapped = err instanceof WorkerRequestError ? err : new WorkerRequestError(err instanceof Error ? err.message : 'Recovery lookup failed', 'network_error')
      if (wrapped.kind === 'caller_cancelled') return { lookupError: wrapped }
      lastError = wrapped
      // If 404 on first try, still allow next backoff retry in case supervisor is finishing admission
    }
  }
  return { lookupError: lastError }
}

async function pollTaskUntilDone(
  id: string,
  initialTask: Record<string, unknown>,
  waitDeadline: number,
  signal?: AbortSignal,
): Promise<{ task: Record<string, unknown>; waitEnded: boolean; waitReason?: 'deadline' | 'poll_errors' | 'caller_cancelled'; lastPollError?: string }> {
  let task = initialTask
  let consecutiveFailures = 0
  let lastPollError: string | undefined
  const pollIntervalMs = Number(process.env.PI_DASHBOARD_WORKER_POLL_MS ?? POLL_MS)

  while (task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'cancelling') {
    if (signal?.aborted) {
      return { task, waitEnded: true, waitReason: 'caller_cancelled' }
    }
    if (Date.now() >= waitDeadline) {
      return { task, waitEnded: true, waitReason: 'deadline' }
    }
    try {
      await sleep(pollIntervalMs, signal)
    } catch {
      return { task, waitEnded: true, waitReason: 'caller_cancelled' }
    }
    try {
      const latest = await request('GET', `/internal/workers/tasks/${encodeURIComponent(id)}`, undefined, { signal })
      task = latest
      consecutiveFailures = 0
      lastPollError = undefined
    } catch (err) {
      if (err instanceof WorkerRequestError && err.kind === 'caller_cancelled') {
        return { task, waitEnded: true, waitReason: 'caller_cancelled' }
      }
      consecutiveFailures++
      lastPollError = err instanceof Error ? err.message : 'Unable to poll worker task'
      if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
        return { task, waitEnded: true, waitReason: 'poll_errors', lastPollError }
      }
    }
  }
  return { task, waitEnded: false }
}

export default function dashboardWorkers(pi: ExtensionAPI) {
  if (!getToken()) return
  pi.registerTool({
    name: 'dashboard_delegate_worker',
    label: 'Delegate to Worker',
    description: 'Delegate a bounded task using global worker tiers. Verify results before acceptance.',
    promptSnippet: 'Use the Multistep Board for Moderate, Complex and escalated work.',
    promptGuidelines: [
      'Handle trivial work directly. For routine tasks use one worker when useful and verify yourself. Moderate and escalated tasks require a board and Pi verification. Avoid separate reviews unless complex.',
      'Choose providers dynamically. Omit providerId to apply user preferences, or choose an enabled provider for a reason. Prefer Sub-Pi for routine coding, Antigravity for web searches (web=true), and advanced tiers for hard tasks. Local research needs no web search.',
      'For complex work publish a complex board, obtain a plan, implement, then complete the automatically added independent reviews. GPT work needs Gemini via Antigravity. Gemini work can be reviewed by GPT via Pi, Sub-Pi or Codex. Keep unavailable reviews pending.',
      'Pass planId and stepIndex for board work. Bound each assignment. Request concise outcomes, files, checks and blockers. Resume by checking linked tasks. Reuse context for corrections.',
      'Workers execute sequentially in the background. If multiple tasks are delegated, they queue automatically.',
      'If a task returns status "still_running" or waitEnded: true, DO NOT resubmit the task. Use dashboard_get_worker_task with the taskId to check its progress.',
      'Use workers for narrow, bounded tasks with concrete deliverables.',
      'Review worker results and project changes yourself before presenting them as accepted.',
      'Do not delegate work that requires interactive user approval, credentials, or recursive worker delegation.',
    ],
    parameters: Type.Object({
      complexity: Type.Union([Type.Literal('routine'), Type.Literal('moderate'), Type.Literal('complex'), Type.Literal('escalated')]),
      planId: Type.Optional(Type.String()),
      stepIndex: Type.Optional(Type.Integer({ minimum: 1 })),
      taskType: Type.Optional(Type.Union([Type.Literal('research'), Type.Literal('plan'), Type.Literal('implement'), Type.Literal('review')])),
      web: Type.Optional(Type.Boolean({ description: 'Online search or web research' })),
      tier: Type.Optional(Type.Union([Type.Literal('standard'), Type.Literal('advanced')])),
      providerId: Type.Optional(Type.Union([
        Type.Literal('sub-pi'),
        Type.Literal('antigravity-cli'),
        Type.Literal('codex-cli'), Type.Literal('claude-cli'),
      ], { description: 'Target worker provider. Omit to apply preferences.' })),
      mode: Type.Union([
        Type.Literal('research'),
        Type.Literal('review'),
        Type.Literal('implement'),
      ], { description: 'Read-only research, read-only review, or project-writing implementation.' }),
      prompt: Type.String({ minLength: 1, maxLength: 12000, description: 'The complete bounded task and expected deliverable.' }),
      bounds: Type.Optional(Type.Object({
        turnLimit: Type.Optional(Type.Integer({ minimum: 1, maximum: 90, description: 'Sub-Pi override. Defaults by complexity: routine 15, moderate 30, complex 60, escalated 90.' })),
        timeoutMinutes: Type.Optional(Type.Number({ minimum: 1, maximum: 30, description: 'Maximum minutes (1-30)' })),
        resultLimitKb: Type.Optional(Type.Number({ minimum: 1, maximum: 64, description: 'Maximum result size in KB (1-64)' })),
      }, { description: 'Optional execution bounds override' })),
    }),
    async execute(toolCallId, parameters, signal?: AbortSignal): Promise<{ content: { type: 'text'; text: string }[]; details: Record<string, unknown>; isError: boolean }> {
      let id = ''
      let recoveredFromSubmissionError = false
      try {
        const payload = {
          taskType: parameters.taskType, web: parameters.web,
          providerId: parameters.providerId,
          mode: parameters.mode,
          prompt: parameters.prompt,
          submissionId: toolCallId,
          complexity: parameters.complexity,
          planId: parameters.planId,
          stepIndex: parameters.stepIndex,
          tier: parameters.tier,
          ...(parameters.bounds ? {
            bounds: {
              ...(parameters.bounds.turnLimit ? { turnLimit: parameters.bounds.turnLimit } : {}),
              ...(parameters.bounds.timeoutMinutes ? { timeoutMs: parameters.bounds.timeoutMinutes * 60_000 } : {}),
              ...(parameters.bounds.resultLimitKb ? { resultLimitBytes: parameters.bounds.resultLimitKb * 1024 } : {}),
            },
          } : {}),
        }
        let created: Record<string, unknown>
        try {
          created = await request('POST', '/internal/workers/tasks', payload, { signal })
        } catch (postError) {
          const reqError = postError instanceof WorkerRequestError
            ? postError
            : new WorkerRequestError(postError instanceof Error ? postError.message : 'Worker delegation failed', 'network_error')

          // Do not attempt recovery for deterministic 4xx validation/permission rejections
          if (reqError.kind === 'http_error' && reqError.statusCode !== undefined && reqError.statusCode >= 400 && reqError.statusCode < 500) {
            throw reqError
          }

          // For timeouts, network errors, 5xx, or caller cancellation after send, attempt lightweight recovery by submissionId
          const recoverySignal = reqError.kind === 'caller_cancelled' ? undefined : signal
          const { task: recovered, lookupError } = await recoverTaskBySubmissionId(toolCallId, recoverySignal)
          if (recovered && recovered.id) {
            created = recovered
            recoveredFromSubmissionError = true
          } else {
            const isUncertain = reqError.kind === 'request_timeout' || reqError.kind === 'network_error' || reqError.kind === 'caller_cancelled' || (reqError.statusCode !== undefined && reqError.statusCode >= 500)
            if (isUncertain) {
              const failureKind = reqError.kind === 'caller_cancelled'
                ? 'caller_cancelled'
                : reqError.kind === 'request_timeout'
                  ? 'request_timeout'
                  : 'request_error'
              const summary = {
                taskId: '',
                submissionId: toolCallId,
                status: 'submission_uncertain',
                failureKind,
                recoverable: true,
                error: reqError.message,
                lookupError: lookupError?.message,
                message: 'The Dashboard worker submission request did not complete cleanly, and the task ID could not be confirmed immediately. The worker task MAY still have been accepted and may be running in the background. DO NOT blindly resubmit a duplicate task. Call dashboard_get_worker_task with taskId set to this submissionId to check if it was accepted.',
              }
              return {
                content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
                details: summary,
                isError: true,
              }
            }
            throw reqError
          }
        }
        id = String(created.id ?? '')
        if (!id) throw new Error('Dashboard did not return a worker task ID')

        // If the caller cancelled while POST was in flight, we still recovered the task ID—return it immediately without waiting
        if (signal?.aborted) {
          const summary = {
            taskId: id,
            submissionId: toolCallId,
            status: ['queued', 'starting', 'running', 'cancelling'].includes(String(created.status)) ? 'still_running' : created.status,
            actualStatus: created.status,
            waitEnded: true,
            failureKind: 'caller_cancelled',
            recovered: recoveredFromSubmissionError,
            message: 'Caller cancelled waiting, but the worker task was accepted. Use dashboard_get_worker_task with this taskId to check progress or retrieve the result.',
            sessionId: created.sessionId,
            result: created.result,
            resultTruncated: created.resultTruncated,
            changedFiles: created.changedFiles,
            error: created.error,
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
            details: summary,
            isError: false,
          }
        }

        const bounds = created.bounds as Record<string, unknown> | undefined
        const taskTimeoutMs = typeof bounds?.timeoutMs === 'number' ? bounds.timeoutMs : MAX_DELEGATE_WAIT_MS - CLEANUP_GRACE_MS
        const waitDeadline = Date.now() + Math.min(MAX_DELEGATE_WAIT_MS, Math.max(60_000, taskTimeoutMs + CLEANUP_GRACE_MS))

        const { task, waitEnded, waitReason, lastPollError } = await pollTaskUntilDone(id, created, waitDeadline, signal)

        if (waitEnded && (task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'cancelling')) {
          const summary = {
            taskId: id,
            submissionId: toolCallId,
            status: 'still_running',
            actualStatus: task.status,
            waitEnded: true,
            waitReason,
            ...(waitReason === 'caller_cancelled' ? { failureKind: 'caller_cancelled' } : waitReason === 'poll_errors' ? { failureKind: 'poll_timeout' } : {}),
            ...(recoveredFromSubmissionError ? { recovered: true } : {}),
            ...(lastPollError ? { pollError: lastPollError } : {}),
            message: waitReason === 'caller_cancelled'
              ? 'Caller stopped waiting while the worker task is still running in the background. DO NOT submit this task again. Use dashboard_get_worker_task with this taskId to check progress or retrieve the final result.'
              : waitReason === 'poll_errors'
                ? 'Polling the Dashboard temporarily failed, but the worker task was already accepted and may still be running. DO NOT submit this task again. Use dashboard_get_worker_task with this taskId to check progress or retrieve the final result.'
                : 'The worker task is still running in the background. DO NOT submit this task again. Use dashboard_get_worker_task with this taskId to check progress or retrieve the final result.',
            sessionId: task.sessionId,
            result: task.result,
            resultTruncated: task.resultTruncated,
            changedFiles: task.changedFiles,
            error: task.error,
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
            details: summary,
            isError: false,
          }
        }

        const summary = {
          taskId: id,
          submissionId: toolCallId,
          status: task.status,
          ...(task.providerId === 'sub-pi' ? { turns: task.turns, turnLimit: (task.bounds as { turnLimit?: number })?.turnLimit } : {}),
          ...(task.status === 'timed-out' ? { failureKind: 'worker_runtime_timeout' } : {}),
          ...(recoveredFromSubmissionError ? { recovered: true } : {}),
          ...(task.cleanupOutcome ? { cleanupOutcome: task.cleanupOutcome } : {}),
          sessionId: task.sessionId,
          result: task.result,
          resultTruncated: task.resultTruncated,
          changedFiles: task.changedFiles,
          error: task.error,
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
          details: summary,
          isError: task.status !== 'completed',
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Worker delegation failed'
        const failureKind = error instanceof WorkerRequestError ? error.kind : 'request_error'
        const details = {
          taskId: id,
          submissionId: toolCallId,
          status: id ? 'still_running' : 'failed',
          failureKind,
          sessionId: undefined,
          result: undefined,
          resultTruncated: false,
          changedFiles: undefined,
          error: message,
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
          details,
          isError: !id,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_continue_worker_task',
    label: 'Continue Worker Task',
    description: 'Continue an existing logical worker task as a new run, preserving its provider, workspace, permission mode, and run history. Use native continuation only where supported; otherwise Dashboard uses a labeled saved handoff.',
    promptSnippet: 'Continue an existing worker task after reviewing its result or verification findings',
    promptGuidelines: [
      'Use the existing taskId; do not submit a new task when a logical task should continue.',
      'After a turn-limit failure check partial work before continuing. Increase turnLimit as needed, or split the task at 90 turns.',
      'Provide a focused continuation instruction and include concrete verification findings or remaining work.',
      'Review the returned continuation mode and task/run status. Native continuation is provider-specific; saved handoff is a new provider session.',
      'Do not use continuation to switch provider, project, permission mode, or unrelated scope.',
    ],
    parameters: Type.Object({
      taskId: Type.String({ minLength: 1, description: 'The existing logical worker task ID.' }),
      prompt: Type.String({ minLength: 1, maxLength: 12000, description: 'Focused next instruction, verification findings, or repair request.' }),
      mode: Type.Optional(Type.Union([
        Type.Literal('research'),
        Type.Literal('review'),
        Type.Literal('implement'),
      ], { description: 'Optional mode; Dashboard rejects permission increases.' })),
      turnLimit: Type.Optional(Type.Integer({ minimum: 1, maximum: 90, description: 'Set a fresh Sub-Pi budget. Omit to increase automatically after a turn-limit failure.' })),
      forceHandoff: Type.Optional(Type.Boolean({ description: 'Force a saved-handoff continuation instead of native continuation when available.' })),
    }),
    async execute(toolCallId, parameters) {
      try {
        const task = await request('POST', `/internal/workers/tasks/${encodeURIComponent(parameters.taskId.trim())}/continue`, {
          prompt: parameters.prompt,
          ...(parameters.mode ? { mode: parameters.mode } : {}),
          turnLimit: parameters.turnLimit,
          ...(parameters.forceHandoff ? { forceHandoff: true } : {}),
        })
        const summary = {
          taskId: String(task.id ?? parameters.taskId),
          runId: task.currentRunId,
          status: task.status,
          ...(task.providerId === 'sub-pi' ? { turns: task.turns, turnLimit: (task.bounds as { turnLimit?: number })?.turnLimit } : {}),
          continuationMode: Array.isArray(task.runs)
            ? (task.runs as Record<string, unknown>[]).find((run) => run.id === task.currentRunId)?.continuationKind
            : undefined,
          providerId: task.providerId,
          providerName: task.providerName,
          sessionId: task.sessionId,
          message: 'Worker continuation accepted as a new run under the existing logical task.',
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
          details: summary,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Worker continuation failed'
        const details = {
          taskId: parameters.taskId,
          runId: undefined,
          status: 'failed',
          continuationMode: undefined,
          providerId: undefined,
          providerName: undefined,
          sessionId: undefined,
          message,
        }
        return {
          content: [{ type: 'text', text: message }],
          details,
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_get_worker_task',
    label: 'Get Worker Task Status',
    description: 'Check the status and retrieve the result of an existing worker task by its taskId. Use this tool when a previous delegation returned waitEnded: true or status: "still_running" instead of rerunning the task.',
    promptSnippet: 'Check the status or wait for the completion of an active or completed worker task',
    promptGuidelines: [
      'Use this tool to poll or retrieve results for a task that was already submitted with dashboard_delegate_worker.',
      'Never resubmit a duplicate task with dashboard_delegate_worker if the previous task is still running.',
    ],
    parameters: Type.Object({
      taskId: Type.String({ minLength: 1, description: 'The task ID returned from dashboard_delegate_worker.' }),
      waitSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 300, description: 'Optional number of seconds to wait/poll for completion before returning current status (default 30, max 300).' })),
    }),
    async execute(toolCallId, parameters, signal?: AbortSignal): Promise<{ content: { type: 'text'; text: string }[]; details: Record<string, unknown>; isError: boolean }> {
      const requestedId = parameters.taskId.trim()
      try {
        let initial: Record<string, unknown>
        try {
          initial = await request('GET', `/internal/workers/tasks/${encodeURIComponent(requestedId)}`, undefined, { signal })
        } catch (firstErr) {
          if (firstErr instanceof WorkerRequestError && firstErr.statusCode === 404) {
            initial = await request('GET', `/internal/workers/tasks/by-submission/${encodeURIComponent(requestedId)}`, undefined, { signal })
          } else {
            throw firstErr
          }
        }
        const id = String(initial.id ?? requestedId)
        const waitSeconds = typeof parameters.waitSeconds === 'number' ? Math.min(300, Math.max(0, parameters.waitSeconds)) : 30
        const waitDeadline = Date.now() + waitSeconds * 1000

        const { task, waitEnded, waitReason, lastPollError } = await pollTaskUntilDone(id, initial, waitDeadline, signal)

        if (waitEnded && (task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'cancelling')) {
          const summary = {
            taskId: id,
            status: 'still_running',
            actualStatus: task.status,
            waitEnded: true,
            waitReason,
            ...(waitReason === 'caller_cancelled' ? { failureKind: 'caller_cancelled' } : waitReason === 'poll_errors' ? { failureKind: 'poll_timeout' } : {}),
            ...(lastPollError ? { pollError: lastPollError } : {}),
            message: 'The worker task is still running in the background. Call dashboard_get_worker_task again later or proceed with other work.',
            sessionId: task.sessionId,
            result: task.result,
            resultTruncated: task.resultTruncated,
            changedFiles: task.changedFiles,
            error: task.error,
          }
          return {
            content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
            details: summary,
            isError: false,
          }
        }

        const summary = {
          taskId: id,
          status: task.status,
          ...(task.providerId === 'sub-pi' ? { turns: task.turns, turnLimit: (task.bounds as { turnLimit?: number })?.turnLimit } : {}),
          ...(task.status === 'timed-out' ? { failureKind: 'worker_runtime_timeout' } : {}),
          ...(task.cleanupOutcome ? { cleanupOutcome: task.cleanupOutcome } : {}),
          sessionId: task.sessionId,
          result: task.result,
          resultTruncated: task.resultTruncated,
          changedFiles: task.changedFiles,
          error: task.error,
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }],
          details: summary,
          isError: task.status !== 'completed',
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to retrieve worker task status'
        const failureKind = error instanceof WorkerRequestError ? error.kind : 'request_error'
        const details = {
          taskId: requestedId,
          status: failureKind === 'request_timeout' || failureKind === 'network_error' ? 'lookup_uncertain' : 'failed',
          failureKind,
          sessionId: undefined,
          result: undefined,
          resultTruncated: false,
          changedFiles: undefined,
          error: message,
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
          details,
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_publish_plan',
    label: 'Publish Multi-Step Plan',
    description: 'Publish a project Multistep Board for Moderate, Complex or escalated work.',
    promptSnippet: 'Create the board before delegating Moderate or harder tasks.',
    promptGuidelines: [
      'Resume existing work via dashboard_get_plan. Preserve accepted steps with dashboard_amend_plan. After each verdict proceed autonomously until final verification or a genuine blocker.',
      'Name steps by objective. Use research (web=true for online), plan, implement or review. Let Pi verify moderate work. Complex boards add independent verification automatically.',
      'Execute each step sequentially with dashboard_delegate_worker, then evaluate the output with dashboard_evaluate_plan_step.',
    ],
    parameters: Type.Object({
      complexity: Type.Union([Type.Literal('moderate'), Type.Literal('complex'), Type.Literal('escalated')]),
      title: Type.String({ minLength: 1, maxLength: 200, description: 'Title of the overall multi-step plan' }),
      steps: Type.Array(Type.Object({
        title: Type.String({ minLength: 1, description: 'Short step description or goal' }),
        prompt: Type.String({ description: 'Detailed instruction for the worker' }),
        taskType: Type.Union([Type.Literal('research'), Type.Literal('plan'), Type.Literal('implement'), Type.Literal('review')]),
        web: Type.Optional(Type.Boolean()),
        criteria: Type.String({ minLength: 1, description: 'Observable acceptance criteria' }),
        providerId: Type.Optional(Type.Union([Type.Literal('sub-pi'), Type.Literal('codex-cli'), Type.Literal('claude-cli'), Type.Literal('antigravity-cli')])),
        tier: Type.Optional(Type.Union([Type.Literal('standard'), Type.Literal('advanced')])),
      }), { minItems: 1, maxItems: 20, description: 'Sequential steps for this plan' }),
    }),
    async execute(toolCallId, parameters) {
      try {
        const plan = await request('POST', '/internal/plan', {
          complexity: parameters.complexity, title: parameters.title,
          steps: parameters.steps,
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }],
          details: plan,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to publish multi-step plan'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_get_plan',
    label: 'Get Multi-Step Plan',
    description: 'Resume from the project board, including criteria, linked task IDs and Pi verdicts.',
    promptSnippet: 'Inspect active multi-step plan and step configuration before delegating',
    promptGuidelines: [
      'Check task status before repeating work.',
    ],
    parameters: Type.Object({}),
    async execute() {
      try {
        const plan = await request('GET', '/internal/plan')
        return {
          content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }],
          details: plan,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to retrieve plan'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_evaluate_plan_step',
    label: 'Evaluate Plan Step',
    description: 'Record Pi\'s evaluation of a completed worker step. Approve to mark complete and proceed to the next step, reject to rerun with feedback, or modify to update remaining steps.',
    promptSnippet: 'Evaluate a completed step against the plan: approve, reject, or modify',
    promptGuidelines: [
      'Inspect worker stdout, changed files, and validation results before recording a verdict.',
      'If approving: marks step as completed so the next step can proceed.',
      'If rejecting: explains what failed and provides clear corrective guidance.',
      'If modifying: call dashboard_amend_plan after the verdict if the remaining plan should be updated based on new findings.',
    ],
    parameters: Type.Object({
      stepIndex: Type.Number({ minimum: 1, description: '1-based index of the step being evaluated' }),
      verdict: Type.Union([
        Type.Literal('approve'),
        Type.Literal('reject'),
        Type.Literal('modify'),
      ], { description: 'Evaluation decision' }),
      notes: Type.String({ minLength: 1, maxLength: 4000, description: 'Pi\'s review findings, QA notes, or corrective instructions' }),
      taskId: Type.String({ description: 'The linked taskId, or primary for a pending step Pi personally performed or independently reviewed with evidence' }),
    }),
    async execute(toolCallId, parameters) {
      try {
        const status = parameters.verdict === 'approve' ? 'completed' : parameters.verdict === 'reject' ? 'failed' : 'pending'
        const updatedPlan = await request('POST', '/internal/plan/step', {
          stepIndex: parameters.stepIndex,
          update: {
            status,
            taskId: parameters.taskId,
            evaluation: {
              verdict: parameters.verdict,
              notes: parameters.notes,
            },
            finishedAt: new Date().toISOString(),
          },
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(updatedPlan, null, 2) }],
          details: updatedPlan,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to evaluate plan step'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_amend_plan',
    label: 'Amend Remaining Plan Steps',
    description: 'Update or replace the remaining steps of an active multi-step plan when execution discoveries require altering the plan.',
    promptSnippet: 'Amend remaining steps of the multi-step plan based on execution discoveries',
    parameters: Type.Object({
      fromStepIndex: Type.Number({ minimum: 1, description: 'Step index from which remaining steps should be replaced' }),
      steps: Type.Array(Type.Object({
        title: Type.String({ minLength: 1, description: 'Short step description or goal' }),
        prompt: Type.String({ description: 'Detailed instruction for the worker' }),
        taskType: Type.Union([Type.Literal('research'), Type.Literal('plan'), Type.Literal('implement'), Type.Literal('review')]),
        web: Type.Optional(Type.Boolean()),
        criteria: Type.String({ minLength: 1, description: 'Observable acceptance criteria' }),
        providerId: Type.Optional(Type.Union([Type.Literal('sub-pi'), Type.Literal('codex-cli'), Type.Literal('claude-cli'), Type.Literal('antigravity-cli')])),
        tier: Type.Optional(Type.Union([Type.Literal('standard'), Type.Literal('advanced')])),
      }), { minItems: 1, maxItems: 20 }),
    }),
    async execute(toolCallId, parameters) {
      try {
        const plan = await request('POST', '/internal/plan/amend', {
          fromStepIndex: parameters.fromStepIndex,
          steps: parameters.steps,
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }],
          details: plan,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to amend plan'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })
}
