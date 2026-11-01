import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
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

function workerPrompt(input: WorkerRunInput, workspace: string): string {
  const role = input.mode === 'implement'
    ? 'You have permission to inspect and edit files inside the current workspace. Implement the requested changes and verify correctness.'
    : input.mode === 'review'
      ? 'Review the project read-only. Identify risks, defects, and concrete recommendations.'
      : 'Research the project read-only and report concise, evidence-based findings.'

  const rules = input.ruleContext ? `\n\nGuidelines:\n${input.ruleContext}\n` : ''

  return `You are a bounded Antigravity CLI worker reporting back to Foci Dashboard.

Active Project Workspace: ${workspace}
CRITICAL WORKSPACE CONFINEMENT:
- All inspected, created, or modified files MUST be located strictly inside the active project workspace root ("${workspace}").
- Do NOT write to ~/.gemini, scratch directories, or temporary paths outside the workspace.
- Write code and markdown files directly into the project directory.

Mode: ${input.mode}
${role}${rules}

Task:
${effectiveWorkerPrompt(input)}

Return a concise, structured summary of your findings and actions inside "${workspace}".`
}

function cleanEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env }
  const removeSet = new Set(['pi_dashboard_auth_token', 'openrouter_api_key', 'pi_dashboard_worker_internal_token', 'codex_home'])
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

interface AgJsonState {
  response: string
  conversationId?: string
  terminal: boolean
  error?: string
  activity?: string
}

function textFrom(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  const texts = value.flatMap((part) => {
    if (!part || typeof part !== 'object') return []
    const item = part as Record<string, unknown>
    return typeof item.text === 'string' ? [item.text] : []
  })
  return texts.length ? texts.join('') : undefined
}

class AgJsonParser {
  readonly state: AgJsonState = { response: '', terminal: false }
  private failed?: string

  parseJson(text: string): AgJsonState {
    if (Buffer.byteLength(text, 'utf8') > 1_048_576) {
      this.failed = 'Antigravity JSON output exceeded the output limit.'
    } else {
      try {
        const value = JSON.parse(text) as unknown
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          this.failed = 'Antigravity returned an invalid JSON response.'
        } else {
          this.consumeValue(value as Record<string, unknown>)
        }
      } catch {
        const lines = text.split('\n')
        let parsedAny = false
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i].trim()
          if (line.startsWith('{') && line.endsWith('}')) {
            try {
              const val = JSON.parse(line) as unknown
              if (val && typeof val === 'object' && !Array.isArray(val)) {
                this.consumeValue(val as Record<string, unknown>)
                parsedAny = true
                break
              }
            } catch {}
          }
        }
        if (!parsedAny) {
          this.failed = 'Antigravity returned malformed JSON output.'
        }
      }
    }
    if (!this.state.terminal && !this.failed) {
      if (this.state.response.trim()) {
        this.state.terminal = true
      } else {
        this.failed = 'Antigravity JSON ended without a terminal success response.'
      }
    }
    if (this.failed) this.state.error = this.failed
    return this.state
  }

  private consumeValue(value: Record<string, unknown>): void {
    if (typeof value.conversation_id === 'string' && value.conversation_id)
      this.state.conversationId = value.conversation_id
    if (typeof value.session_id === 'string' && value.session_id)
      this.state.conversationId = value.session_id
    const type = typeof value.type === 'string' ? value.type.toLowerCase() : ''
    const status = typeof value.status === 'string' ? value.status.toUpperCase() : ''
    if (status === 'ERROR' || status === 'FAILED' || value.is_error === true || value.error) {
      this.failed ??= typeof value.error === 'string' ? value.error : 'Antigravity reported a provider error.'
      return
    }
    if (status === 'SUCCESS' && typeof value.response === 'string') {
      this.state.response = value.response
      this.state.terminal = true
      return
    }
    if (['init', 'session', 'session_start', 'system', 'system_init', 'metadata', 'stream_start'].includes(type))
      return
    if (type.startsWith('tool_') || type === 'tool_use' || type === 'tool_result') {
      this.state.activity = type.replaceAll('_', ' ')
      return
    }
    if (type === 'assistant' || type === 'message' || type === 'assistant_message') {
      const content = textFrom(value.content) ?? textFrom(value.text)
      if (content) this.state.response += content
      this.state.activity = 'assistant response'
      return
    }
    if (type === 'result' || type === 'response') {
      const success = value.status === 'SUCCESS'
        || value.success === true || value.subtype === 'success'
      const response = textFrom(value.response)
        ?? textFrom(value.result) ?? textFrom(value.output)
      if (success && response?.trim()) {
        this.state.response = response
        this.state.terminal = true
      } else {
        this.failed ??= 'Antigravity result event did not confirm successful nonempty output.'
      }
      return
    }
    if (typeof value.response === 'string') {
      this.state.response = value.response
      this.state.terminal = true
      return
    }
    this.failed ??= `Antigravity emitted an unknown output type${type ? ` (${type})` : ''}.`
  }
}

export interface AntigravityWorkerOptions {
  workspace: string
  git: GitService
  enabled: boolean
  antigravityHome?: string
  command?: string
  commandArgs?: string[]
}

const APPROVED_MODELS = new Set(['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.1-pro'])
const APPROVED_EFFORTS = new Set(['low', 'medium', 'high'])

export class AntigravityWorkerAdapter implements WorkerAdapter {
  private active?: { taskId: string; child: ChildProcess; identity: Promise<ProcessIdentity | undefined> }

  constructor(private readonly options: AntigravityWorkerOptions) {}

  get provider(): WorkerProviderStatus {
    const defaultHome = this.options.antigravityHome ?? join(homedir(), '.gemini')
    const cliHome = join(defaultHome, 'antigravity-cli')
    const authenticated = existsSync(join(cliHome, 'antigravity-oauth-token')) || existsSync(join(defaultHome, 'antigravity-cli'))
    const ready = this.options.enabled && authenticated

    return {
      id: 'antigravity-cli',
      name: 'Antigravity CLI',
      description: 'Google Antigravity running with full research, review, and implement capabilities.',
      kind: 'external',
      status: ready ? 'ready' : this.options.enabled ? 'unavailable' : 'disabled',
      statusLabel: ready ? 'Installed and ready' : this.options.enabled ? 'Installed; select Connect to sign in' : 'Disabled by configuration',
      modes: ['research', 'review', 'implement'] as WorkerMode[],
      enabled: this.options.enabled,
      capabilities: { nativeSessions: true, continuation: true, structuredEvents: false, cancellation: true, modelSelection: true },
      loginCommand: 'exec agy',
      manageCommand: 'exec agy',
    }
  }

  async run(input: WorkerRunInput, hooks: WorkerRunHooks): Promise<WorkerRunOutput> {
    if (this.active) throw new Error('Antigravity CLI is already running another task')
    const before = (await this.options.git.status()).entries
    const timeout = `${Math.max(60, Math.ceil(input.bounds.timeoutMs / 1_000))}s`
    const command = this.options.command ?? resolveExecutable('agy')
    const requestedModel = input.model?.id
    if (requestedModel && !/^[a-zA-Z0-9_.:/-]+$/.test(requestedModel)) {
      throw new Error(`Antigravity model '${requestedModel}' is not valid`)
    }
    const requestedEffort = input.thinkingLevel
    if (requestedEffort && !APPROVED_EFFORTS.has(requestedEffort)) {
      throw new Error(`Antigravity effort '${requestedEffort}' is not approved; use low, medium, or high`)
    }

    const isContinuation = input.continuation?.kind === 'native' && Boolean(input.continuation.sessionId)
    const prompt = isContinuation
      ? effectiveWorkerPrompt(input)
      : workerPrompt(input, this.options.workspace)

    const args = [
      ...(this.options.commandArgs ?? []),
      ...(requestedModel ? ['--model', requestedModel] : []),
      ...(requestedEffort ? ['--effort', requestedEffort] : []),
      '--add-dir', this.options.workspace,
      ...(isContinuation ? ['--conversation', input.continuation!.sessionId!] : []),
      '--print', prompt,
      '--sandbox',
      '--disable-slash-commands',
      ...(input.mode === 'implement' ? ['--dangerously-skip-permissions'] : []),
      '--output-format', 'json',
      '--print-timeout', timeout,
    ]

    const child = spawn(command, args, {
      cwd: this.options.workspace,
      env: cleanEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      ...processGroupOptions(),
    })

    const termination = captureTermination(child)
    const identity = captureProcessIdentity(child)
    this.active = { taskId: input.taskId, child, identity }
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => { stdout = `${stdout}${chunk.toString('utf8')}`.slice(-1_048_576) })
    child.stderr?.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString('utf8')}`.slice(-16_384) })

    void identity.then((value) => value && hooks.onProcess?.(value)).catch(() => undefined)
    await hooks.onProgress(`Antigravity is working on ${input.mode} task.`, 1)

    try {
      const { exitCode, signal } = await termination
      const output = stdout.trim()
      const parser = new AgJsonParser()
      const parsedState = parser.parseJson(output)
      const conversationId = parsedState.conversationId
      const textResult = parsedState.response || output

      if (conversationId) {
        await hooks.onSession(conversationId)
      }

      if (exitCode !== 0) {
        const partial = textResult ? boundedText(textResult, input.bounds.resultLimitBytes) : undefined
        throw new WorkerRunError(
          `Antigravity CLI exited with code ${exitCode ?? 'unknown'}${signal ? ` (signal ${signal})` : ''}${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
          partial?.text,
          partial?.truncated,
          exitCode,
          signal,
        )
      }

      if (parsedState.error) {
        const partial = textResult ? boundedText(textResult, input.bounds.resultLimitBytes) : undefined
        throw new WorkerRunError(
          `Antigravity provider error: ${parsedState.error}${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
          partial?.text,
          partial?.truncated,
          exitCode,
          signal,
        )
      }

      const bounded = boundedText(textResult || stderr.trim() || 'Antigravity finished without a text result.', input.bounds.resultLimitBytes)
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
          actionsTaken: files.length ? [`Modified ${files.length} file(s)`] : ['Completed task inspection'],
          changedFiles: files,
          warnings: stderr.trim() ? [stderr.trim().slice(0, 200)] : [],
          ...(conversationId ? { sessionId: conversationId } : {}),
        },
      }
    } finally {
      if (this.active?.taskId === input.taskId) this.active = undefined
    }
  }

  async cancel(taskId: string): Promise<void> {
    const active = this.active
    if (active?.taskId !== taskId) return
    await terminateProcessTree(active.child, { identity: await active.identity })
  }
}
