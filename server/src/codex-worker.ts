import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { GitService, GitStatusEntry } from './git-service.js'
import { captureProcessIdentity, processGroupOptions, resolveExecutable, terminateProcessTree, type ProcessIdentity } from './process-control.js'
import { effectiveWorkerPrompt } from './worker-handoff.js'
import { WorkerRunError } from './worker-run-error.js'
import type { WorkerAdapter, WorkerChangedFile, WorkerMode, WorkerProviderStatus, WorkerRunHooks, WorkerRunInput, WorkerRunOutput } from './worker-types.js'

function boundedText(value: string, limit: number): { text: string; truncated: boolean } {
  const text = value.trim()
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length <= limit) return { text, truncated: false }
  return { text: `${buffer.subarray(0, limit).toString('utf8')}\n\n[Result truncated by Dashboard]`, truncated: true }
}

function entryKey(entry: GitStatusEntry): string {
  return `${entry.index}${entry.workingTree}:${entry.state}`
}

function changedFiles(before: GitStatusEntry[], after: GitStatusEntry[]): WorkerChangedFile[] {
  const baseline = new Map(before.map((entry) => [entry.path, entryKey(entry)]))
  return after
    .filter((entry) => baseline.get(entry.path) !== entryKey(entry))
    .map((entry) => ({ path: entry.path, state: entry.state }))
    .sort((left, right) => left.path.localeCompare(right.path))
}

function codexPrompt(input: WorkerRunInput, workspace: string): string {
  const policy = input.mode === 'implement'
    ? 'You may edit files inside the current project workspace and run focused validation. Do not commit, push, access credentials, or change external systems.'
    : input.mode === 'review'
      ? 'Review only. Do not edit files or run commands that change project or external state.'
      : 'Research this project only. Stay read-only and do not change project or external state.'

  const rules = input.ruleContext ? `\n\nGuidelines:\n${input.ruleContext}\n` : ''

  return `You are a bounded Codex worker reporting back to Foci Dashboard.

Active Project Workspace: ${workspace}
CRITICAL WORKSPACE CONFINEMENT:
- All inspected, created, or modified files MUST be located strictly inside the active project workspace root ("${workspace}").
- Do NOT write to ~/.codex, temporary paths, or directories outside "${workspace}".
- Write code and test files directly inside the project directory.

Mode: ${input.mode}
${policy}${rules}

Task:
${input.prompt}

Return a concise result with findings, validation, and changed files if any.`
}

function cleanEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env }
  const removeSet = new Set(['pi_dashboard_auth_token', 'openrouter_api_key', 'pi_dashboard_worker_internal_token'])
  for (const key of Object.keys(environment)) {
    if (removeSet.has(key.toLowerCase())) {
      delete environment[key]
    }
  }
  return environment
}

function captureTermination(child: ChildProcess): Promise<{
  exitCode: number | null
  signal: NodeJS.Signals | null
}> {
  return new Promise((resolve, reject) => {
    let spawnError: Error | undefined
    child.once('error', (error) => { spawnError = error })
    child.once('close', (exitCode, signal) => {
      if (spawnError) reject(spawnError)
      else resolve({ exitCode, signal })
    })
  })
}

export interface CodexWorkerOptions {
  workspace: string
  git: GitService
  enabled: boolean
  codexHome?: string
}

export class CodexWorkerAdapter implements WorkerAdapter {
  private active?: { taskId: string; child: ChildProcess; identity: Promise<ProcessIdentity | undefined> }

  constructor(private readonly options: CodexWorkerOptions) {}

  get provider(): WorkerProviderStatus {
    const codexHome = this.options.codexHome ?? join(homedir(), '.codex')
    const authenticated = existsSync(join(codexHome, 'auth.json')) || existsSync(codexHome)
    const ready = this.options.enabled && authenticated

    return {
      id: 'codex-cli',
      name: 'Codex CLI',
      description: 'OpenAI Codex running non-interactively in the project workspace.',
      kind: 'external',
      status: ready ? 'ready' : this.options.enabled ? 'unavailable' : 'disabled',
      statusLabel: ready ? 'Installed and signed in' : this.options.enabled ? 'Installed; select Connect to sign in' : 'Disabled by configuration',
      modes: ['research', 'review', 'implement'] as WorkerMode[],
      enabled: this.options.enabled,
      capabilities: { nativeSessions: true, continuation: true, structuredEvents: true, cancellation: true, modelSelection: true },
      loginCommand: 'exec codex login --device-auth',
      manageCommand: 'exec codex',
    }
  }

  async run(input: WorkerRunInput, hooks: WorkerRunHooks): Promise<WorkerRunOutput> {
    if (this.active) throw new Error('Codex CLI is already running another task')
    const before = (await this.options.git.status()).entries
    const command = resolveExecutable('codex')
    const continuation = input.continuation?.kind === 'native' && Boolean(input.continuation.sessionId)
    const effectivePrompt = effectiveWorkerPrompt(input)
    const prompt = continuation
      ? effectivePrompt
      : codexPrompt({ ...input, prompt: effectivePrompt }, this.options.workspace)
    const effort = input.thinkingLevel
    const sandboxMode = input.mode === 'implement' ? 'workspace-write' : 'read-only'
    const configArgs = [
      '-c', `sandbox_mode="${sandboxMode}"`,
      '-c', 'approval_policy="never"',
      ...(effort ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : []),
    ]
    const args = continuation
      ? [
          'exec', 'resume', '--json', '--skip-git-repo-check',
          ...configArgs,
          ...(input.model?.id ? ['--model', input.model.id] : []),
          input.continuation!.sessionId!, '-',
        ]
      : [
          'exec',
          '-C', this.options.workspace,
          '--add-dir', this.options.workspace,
          '--json', '--skip-git-repo-check',
          ...configArgs,
          ...(input.model?.id ? ['--model', input.model.id] : []),
          '-',
        ]

    const child = spawn(command, args, {
      cwd: this.options.workspace,
      env: cleanEnvironment(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...processGroupOptions(),
    })

    const termination = captureTermination(child)
    const identity = captureProcessIdentity(child)
    this.active = { taskId: input.taskId, child, identity }
    void identity.then((value) => value && hooks.onProcess?.(value)).catch(() => undefined)
    let turns = 0
    let result = ''
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString('utf8')}`.slice(-16_384) })
    const lines = createInterface({ input: child.stdout! })
    lines.on('line', (line) => {
      let event: Record<string, unknown>
      try { event = JSON.parse(line) as Record<string, unknown> } catch { return }
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') void hooks.onSession(event.thread_id)
      if (event.type === 'turn.started') {
        turns += 1
        void hooks.onProgress(`Codex is working (turn ${turns}).`, turns)
      }
      if (event.type === 'item.started') {
        const item = event.item as Record<string, unknown> | undefined
        const kind = typeof item?.type === 'string' ? item.type.replaceAll('_', ' ') : 'task'
        void hooks.onProgress(`Codex is running ${kind}.`, turns)
      }
      if (event.type === 'item.completed') {
        const item = event.item as Record<string, unknown> | undefined
        if (item?.type === 'agent_message' && typeof item.text === 'string') result = boundedText(item.text, Math.max(input.bounds.resultLimitBytes, 64 * 1024)).text
      }
      if (event.type === 'error' && typeof event.message === 'string') stderr = `${stderr}\n${event.message}`.trim()
    })

    child.stdin?.end(prompt)

    try {
      const { exitCode, signal } = await termination
      if (exitCode !== 0) {
        const partial = result ? boundedText(result, input.bounds.resultLimitBytes) : undefined
        throw new WorkerRunError(
          `Codex CLI exited with code ${exitCode ?? 'unknown'}${signal ? ` (signal ${signal})` : ''}${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
          partial?.text,
          partial?.truncated,
          exitCode,
          signal,
        )
      }
      const bounded = boundedText(result || 'Codex finished without a text result.', input.bounds.resultLimitBytes)
      const after = (await this.options.git.status()).entries
      const files = changedFiles(before, after)

      return {
        result: bounded.text,
        resultTruncated: bounded.truncated,
        changedFiles: files,
        exitCode,
        signal,
        resultEnvelope: {
          summary: bounded.text.slice(0, 300),
          actionsTaken: files.length ? [`Modified ${files.length} file(s)`] : ['Completed code analysis'],
          changedFiles: files,
          warnings: stderr.trim() ? [stderr.trim().slice(0, 200)] : [],
        },
      }
    } finally {
      lines.close()
      if (this.active?.taskId === input.taskId) this.active = undefined
    }
  }

  async cancel(taskId: string): Promise<void> {
    const active = this.active
    if (active?.taskId !== taskId) return
    await terminateProcessTree(active.child, { identity: await active.identity })
  }
}
