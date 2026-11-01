import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { Agent, request as httpRequest } from 'node:http'
import { Type } from '@sinclair/typebox'

function getToken(): string {
  return process.env.PI_DASHBOARD_WORKER_INTERNAL_TOKEN ?? ''
}

function getPort(): number {
  return Number(process.env.PORT ?? 4317)
}

const MAX_RESPONSE_BYTES = 64 * 1024
const POLL_MS = 2_000
const MAX_DELEGATE_WAIT_MS = 31 * 60_000
const CLEANUP_GRACE_MS = 30_000
const MAX_CONSECUTIVE_POLL_FAILURES = 5

const httpAgent = new Agent({
  keepAlive: true,
  maxSockets: 10,
  keepAliveMsecs: 10_000,
})

function request(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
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
      timeout: 60_000,
    }, (response) => {
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) response.destroy(new Error('Worker response is too large'))
        else chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('end', () => {
        let parsed: Record<string, unknown>
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> } catch { reject(new Error('Dashboard returned an invalid worker response')); return }
        if ((response.statusCode ?? 500) >= 400) reject(new Error(typeof parsed.error === 'string' ? parsed.error : 'Worker request failed'))
        else resolve(parsed)
      })
    })
    req.on('timeout', () => req.destroy(new Error('Worker request timed out')))
    req.on('error', reject)
    req.end(payload)
  })
}

async function pollTaskUntilDone(
  id: string,
  initialTask: Record<string, unknown>,
  waitDeadline: number,
): Promise<{ task: Record<string, unknown>; waitEnded: boolean }> {
  let task = initialTask
  let consecutiveFailures = 0

  while (task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'cancelling') {
    if (Date.now() >= waitDeadline) {
      return { task, waitEnded: true }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    try {
      const latest = await request('GET', `/internal/workers/tasks/${encodeURIComponent(id)}`)
      task = latest
      consecutiveFailures = 0
    } catch {
      consecutiveFailures++
      if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) {
        return { task, waitEnded: true }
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
    description: 'Send one bounded task to an enabled worker provider (Sub PI, Antigravity CLI, Codex CLI, Claude CLI). Consult WORKERS.md rules for provider specialization. Returns a concise result envelope; Primary PI must review all findings and changes.',
    promptSnippet: 'Delegate a narrow research, review, or implementation task to a specialized worker CLI',
    promptGuidelines: [
      'Consult WORKERS.md routing rules when choosing which provider to delegate to (e.g. antigravity-cli for science/deep reasoning, codex-cli for fast code/tests, claude-cli for docs/critique, sub-pi for native Pi tasks).',
      'Optionally specify model (e.g. "gemini-3.8-flash", "gpt-4o", "openrouter/model-name") and thinkingLevel ("low", "medium", "high") based on WORKERS.md rules.',
      'Workers execute sequentially in the background. If multiple tasks are delegated, they queue automatically.',
      'If a task returns status "still_running" or waitEnded: true, DO NOT resubmit the task. Use dashboard_get_worker_task with the taskId to check its progress.',
      'Use workers for narrow, bounded tasks with concrete deliverables.',
      'Review worker results and project changes yourself before presenting them as accepted.',
      'Do not delegate work that requires interactive user approval, credentials, or recursive worker delegation.',
      'When delegating to Jev or using "openrouter/typesafe/jev-1.13": Jev is a high-speed System-One structured decision engine, NOT a free-form code generator. Frame prompts with concrete context and a structured decision question with explicit choices (e.g. Choices: [ACCEPT, REJECT, RETRY] or Yes/No) rather than asking for long code or prose.',
    ],
    parameters: Type.Object({
      role: Type.Optional(Type.String({ description: 'Optional worker role from roster (e.g. "jev", "planner", "coder", "engineer", "scout", "reviewer", "scribe"). If set, providerId, model, and thinkingLevel are automatically resolved.' })),
      providerId: Type.Optional(Type.Union([
        Type.Literal('sub-pi'),
        Type.Literal('antigravity-cli'),
        Type.Literal('codex-cli'),
        Type.Literal('claude-cli'),
      ], { description: 'Target worker provider. Defaults to sub-pi if omitted.' })),
      mode: Type.Union([
        Type.Literal('research'),
        Type.Literal('review'),
        Type.Literal('implement'),
      ], { description: 'Read-only research, read-only review, or project-writing implementation.' }),
      prompt: Type.String({ minLength: 1, maxLength: 12000, description: 'The complete bounded task and expected deliverable.' }),
      model: Type.Optional(Type.String({ description: 'Optional model identifier to use for this task (e.g. "gemini-3.8-flash", "gpt-4o", "openrouter/typesafe/jev-1.13").' })),
      thinkingLevel: Type.Optional(Type.String({ description: 'Optional reasoning effort level: low, medium, or high.' })),
      bounds: Type.Optional(Type.Object({
        turnLimit: Type.Optional(Type.Number({ minimum: 1, maximum: 30, description: 'Maximum turns (1-30)' })),
        timeoutMinutes: Type.Optional(Type.Number({ minimum: 1, maximum: 30, description: 'Maximum minutes (1-30)' })),
        resultLimitKb: Type.Optional(Type.Number({ minimum: 1, maximum: 64, description: 'Maximum result size in KB (1-64)' })),
      }, { description: 'Optional execution bounds override' })),
    }),
    async execute(toolCallId, parameters) {
      let id = ''
      try {
        const payload = {
          role: parameters.role,
          providerId: parameters.providerId,
          mode: parameters.mode,
          prompt: parameters.prompt,
          submissionId: toolCallId,
          ...(parameters.model ? { model: parameters.model } : {}),
          ...(parameters.thinkingLevel ? { thinkingLevel: parameters.thinkingLevel } : {}),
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
          created = await request('POST', '/internal/workers/tasks', payload)
        } catch (postError) {
          let recovered: Record<string, unknown> | undefined
          try {
            const list = await request('GET', '/internal/workers/tasks')
            const tasks = Array.isArray(list.tasks) ? list.tasks as Record<string, unknown>[] : []
            const targetPrompt = parameters.prompt.trim()
            const targetProvider = parameters.providerId || 'sub-pi'
            recovered = tasks.find((t) =>
              t.submissionId === toolCallId ||
              (['queued', 'starting', 'running'].includes(String(t.status)) &&
                t.providerId === targetProvider &&
                t.mode === parameters.mode &&
                typeof t.prompt === 'string' &&
                t.prompt.trim() === targetPrompt)
            )
          } catch {}
          if (recovered && recovered.id) {
            created = recovered
          } else {
            throw postError
          }
        }
        id = String(created.id ?? '')
        if (!id) throw new Error('Dashboard did not return a worker task ID')

        const bounds = created.bounds as Record<string, unknown> | undefined
        const taskTimeoutMs = typeof bounds?.timeoutMs === 'number' ? bounds.timeoutMs : MAX_DELEGATE_WAIT_MS - CLEANUP_GRACE_MS
        const waitDeadline = Date.now() + Math.min(MAX_DELEGATE_WAIT_MS, Math.max(60_000, taskTimeoutMs + CLEANUP_GRACE_MS))

        const { task, waitEnded } = await pollTaskUntilDone(id, created, waitDeadline)

        if (waitEnded && (task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'cancelling')) {
          const summary = {
            taskId: id,
            status: 'still_running',
            actualStatus: task.status,
            waitEnded: true,
            message: 'The worker task is still running in the background. DO NOT submit this task again. Use dashboard_get_worker_task with this taskId to check progress or retrieve the final result.',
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
        return {
          content: [{ type: 'text', text: message }],
          details: {
            taskId: id,
            status: id ? 'still_running' : 'failed',
            sessionId: undefined,
            result: undefined,
            resultTruncated: false,
            changedFiles: undefined,
            error: message,
          },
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
      forceHandoff: Type.Optional(Type.Boolean({ description: 'Force a saved-handoff continuation instead of native continuation when available.' })),
    }),
    async execute(toolCallId, parameters) {
      try {
        const task = await request('POST', `/internal/workers/tasks/${encodeURIComponent(parameters.taskId.trim())}/continue`, {
          prompt: parameters.prompt,
          ...(parameters.mode ? { mode: parameters.mode } : {}),
          ...(parameters.forceHandoff ? { forceHandoff: true } : {}),
        })
        const summary = {
          taskId: String(task.id ?? parameters.taskId),
          runId: task.currentRunId,
          status: task.status,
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
    async execute(toolCallId, parameters) {
      const id = parameters.taskId.trim()
      try {
        const initial = await request('GET', `/internal/workers/tasks/${encodeURIComponent(id)}`)
        const waitSeconds = typeof parameters.waitSeconds === 'number' ? Math.min(300, Math.max(0, parameters.waitSeconds)) : 30
        const waitDeadline = Date.now() + waitSeconds * 1000

        const { task, waitEnded } = await pollTaskUntilDone(id, initial, waitDeadline)

        if (waitEnded && (task.status === 'queued' || task.status === 'starting' || task.status === 'running' || task.status === 'cancelling')) {
          const summary = {
            taskId: id,
            status: 'still_running',
            actualStatus: task.status,
            waitEnded: true,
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
        return {
          content: [{ type: 'text', text: message }],
          details: {
            taskId: id,
            status: 'failed',
            sessionId: undefined,
            result: undefined,
            resultTruncated: false,
            changedFiles: undefined,
            error: message,
          },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_plan_execution_goal',
    label: 'Plan Execution Goal',
    description: 'Create an autonomous execution goal with a phased task plan. Tracks sequential execution, worker delegation, and Pi review decisions in the Foci Dashboard Execution tab.',
    promptSnippet: 'Create a structured execution goal with tasks for autonomous worker execution and Pi review',
    promptGuidelines: [
      'Break high-level goals into 3-7 clear, sequential tasks.',
      'For each task, assign an appropriate provider or role name (e.g. planner, coder, engineer, reviewer, scout, jev, or antigravity-cli, codex-cli, sub-pi, claude-cli).',
      'For fast automated gatekeeping, routing, or verification triage, assign Jev (sub-pi with openrouter/typesafe/jev-1.13) in review mode with concrete Choice or Yes/No questions.',
      'Specify concrete expectedDeliverable criteria so you can rigorously evaluate worker output before accepting.',
    ],
    parameters: Type.Object({
      title: Type.String({ minLength: 1, maxLength: 200, description: 'Title of the execution goal' }),
      description: Type.Optional(Type.String({ maxLength: 2000, description: 'Context and success criteria for the goal' })),
      tasks: Type.Array(Type.Object({
        title: Type.String({ minLength: 1, description: 'Short task title' }),
        description: Type.String({ description: 'Detailed instruction for the worker' }),
        expectedDeliverable: Type.String({ description: 'What evidence or file output Pi must verify before accepting' }),
        assignedProviderId: Type.Optional(Type.String({ description: 'Assigned provider or role name (e.g. "jev", "planner", "coder", "engineer", "scout", "reviewer", "sub-pi", "antigravity-cli", "codex-cli", "claude-cli")' })),
        mode: Type.Optional(Type.Union([
          Type.Literal('research'),
          Type.Literal('review'),
          Type.Literal('implement'),
        ])),
      }), { minItems: 1, maxItems: 20, description: 'Sequential tasks for this goal' }),
    }),
    async execute(toolCallId, parameters) {
      try {
        const goal = await request('POST', '/internal/execution/plan', {
          title: parameters.title,
          description: parameters.description ?? '',
          tasks: parameters.tasks,
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(goal, null, 2) }],
          details: goal,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to create execution goal'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_get_execution_state',
    label: 'Get Execution State',
    description: 'Retrieve the active execution goals, task statuses, current pending task, and decision history from the Foci Dashboard execution loop.',
    promptSnippet: 'Inspect current goals and progress in the autonomous execution loop',
    promptGuidelines: [
      'Call this to inspect which tasks are pending, in-progress, or awaiting Pi evaluation.',
    ],
    parameters: Type.Object({
      goalId: Type.Optional(Type.String({ description: 'Optional ID of a specific goal to inspect' })),
    }),
    async execute() {
      try {
        const state = await request('GET', '/internal/execution/state')
        return {
          content: [{ type: 'text', text: JSON.stringify(state, null, 2) }],
          details: state,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to retrieve execution state'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_record_task_decision',
    label: 'Record Task Decision',
    description: 'Record Pi\'s evaluation of a completed worker task: accept to advance to the next task, reject to retry with feedback, or revise to update the plan.',
    promptSnippet: 'Record an accept, reject, or revise decision on worker deliverable evidence',
    promptGuidelines: [
      'Inspect worker results, git diff, or test outputs before recording a verdict.',
      'If accepting, the execution engine automatically advances the next eligible task to in-progress.',
      'If rejecting, specify the reason and clear nextAction instructions for the retry.',
    ],
    parameters: Type.Object({
      goalId: Type.String({ minLength: 1, description: 'ID of the goal' }),
      taskId: Type.String({ minLength: 1, description: 'ID of the task evaluated' }),
      verdict: Type.Union([
        Type.Literal('accept'),
        Type.Literal('reject'),
        Type.Literal('revise'),
      ], { description: 'Evaluation decision' }),
      reason: Type.String({ minLength: 1, maxLength: 4000, description: 'Pi\'s review findings and reasoning' }),
      nextAction: Type.Optional(Type.String({ maxLength: 2000, description: 'Next step or guidance for the worker if rejected/revised' })),
    }),
    async execute(toolCallId, parameters) {
      try {
        const updatedGoal = await request('POST', '/internal/execution/decision', {
          goalId: parameters.goalId,
          taskId: parameters.taskId,
          verdict: parameters.verdict,
          reason: parameters.reason,
          nextAction: parameters.nextAction ?? '',
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(updatedGoal, null, 2) }],
          details: updatedGoal,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to record task decision'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })

  pi.registerTool({
    name: 'dashboard_evaluate_goal',
    label: 'Evaluate Goal Completion',
    description: 'Provide final evaluation and complete an execution goal once all constituent tasks have finished.',
    promptSnippet: 'Complete an execution goal with an overall retrospective evaluation',
    promptGuidelines: [
      'Call this once all tasks are accepted to record an overall evaluation and mark the goal completed.',
    ],
    parameters: Type.Object({
      goalId: Type.String({ minLength: 1, description: 'ID of the goal' }),
      overallEvaluation: Type.String({ minLength: 1, maxLength: 5000, description: 'Final summary, deliverable quality, and verification synthesis' }),
    }),
    async execute(toolCallId, parameters) {
      try {
        const completedGoal = await request('POST', '/internal/execution/evaluate', {
          goalId: parameters.goalId,
          overallEvaluation: parameters.overallEvaluation,
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(completedGoal, null, 2) }],
          details: completedGoal,
          isError: false,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to evaluate goal'
        return {
          content: [{ type: 'text', text: message }],
          details: { error: message },
          isError: true,
        }
      }
    },
  })
}
