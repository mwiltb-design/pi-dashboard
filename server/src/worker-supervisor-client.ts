import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, mkdir, open, readFile, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { atomicWriteFile } from './durable-file.js'
import { WorkerError } from './worker-coordinator.js'
import type { WorkerConfiguration, WorkerTask } from './worker-types.js'
import type { SupervisorRequest, SupervisorResponse, WorkerSupervisorConfig } from './worker-supervisor-types.js'

const MAX_MESSAGE_BYTES = 3 * 1024 * 1024

export function supervisorPipePath(dataDir: string): string {
  const normalized = resolve(dataDir).toLowerCase().replaceAll('\\', '/')
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 24)
  return process.platform === 'win32' ? `\\\\.\\pipe\\foci-supervisor-${hash}` : join(tmpdir(), `foci-supervisor-${hash}.sock`)
}

async function tokenFor(dataDir: string): Promise<string> {
  await mkdir(dataDir, { recursive: true })
  const path = join(dataDir, 'worker-supervisor.token')
  const readToken = async () => {
    const value = (await readFile(path, 'utf8')).trim()
    if (!value) throw new Error('Supervisor token file is empty')
    return value
  }
  try {
    return await readToken()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  // Publish a fully written file without replacing a concurrent creator's token.
  const temporary = path + '.' + randomUUID()
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(randomBytes(32).toString('base64url') + '\n')
      await handle.sync()
    } finally {
      await handle.close()
    }
    try {
      await link(temporary, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    return await readToken()
  } finally {
    await rm(temporary, { force: true, recursive: false }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error
      await new Promise(resolve => setTimeout(resolve, 100))
      await rm(temporary, { force: true })
    }).catch(() => {
      process.emitWarning('Unable to remove temporary supervisor file')
    })
  }
}

export class WorkerSupervisorClient {
  private token = ''
  private readonly pipePath: string
  private readonly configPath: string
  private reconnecting?: Promise<void>

  constructor(private readonly config: WorkerSupervisorConfig) {
    this.pipePath = supervisorPipePath(config.dataDir)
    this.configPath = join(config.dataDir, 'worker-supervisor-config.json')
  }

  async initialize(): Promise<void> {
    this.token = await tokenFor(this.config.dataDir)
    await atomicWriteFile(this.configPath, `${JSON.stringify(this.config, null, 2)}\n`)
    await this.ensureSupervisor()
  }

  private async ensureSupervisor(): Promise<void> {
    if (this.reconnecting) return this.reconnecting
    const reconnect = this.connectOrStart()
    this.reconnecting = reconnect
    try {
      await reconnect
    } finally {
      if (this.reconnecting === reconnect) this.reconnecting = undefined
    }
  }

  private async connectOrStart(): Promise<void> {
    try {
      await this.rawCall('ping')
      return
    } catch {
      // No owner is listening yet. The named pipe arbitrates simultaneous launch attempts.
    }
    const entryJs = resolve(import.meta.dirname, 'worker-supervisor-process.js')
    const entryTs = resolve(import.meta.dirname, 'worker-supervisor-process.ts')
    const isCompiled = existsSync(entryJs)
    const entry = isCompiled ? entryJs : entryTs
    const spawnArgs = isCompiled
      ? [entry, '--config', this.configPath]
      : ['--import', 'tsx', entry, '--config', this.configPath]
    const child = spawn(process.execPath, spawnArgs, {
      cwd: resolve(import.meta.dirname, '..'),
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PI_DASHBOARD_SUPERVISOR: '1' },
    })
    child.unref()

    const deadline = Date.now() + 10_000
    let lastError: unknown
    while (Date.now() < deadline) {
      try {
        await this.rawCall('ping')
        return
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    throw new WorkerError(`Worker supervisor did not start: ${lastError instanceof Error ? lastError.message : 'connection timed out'}`, 503)
  }

  async close(): Promise<void> {
    // Disconnecting a Dashboard must not cancel supervisor-owned work.
  }

  async info(): Promise<{ ok: boolean; pid: number; workspace: string }> { return this.call('ping') }
  async shutdown(): Promise<void> { await this.call('shutdown') }
  async providers(): Promise<import('./worker-types.js').WorkerProviderStatus[]> {
    try { return await this.call('providers') }
    catch (error) {
      // A pre-upgrade supervisor may still own an active project.
      if (error instanceof WorkerError && error.status === 404) return (await this.snapshot()).providers
      throw error
    }
  }
  async snapshot(): Promise<any> { return this.call('snapshot') }
  async get(id: string): Promise<WorkerTask | undefined> { return this.call('get', { id }) }
  async progress(id: string): Promise<Pick<WorkerTask, 'id' | 'currentRunId' | 'status' | 'startedAt' | 'finishedAt' | 'error'> | undefined> {
    return this.call('get', { id, progressOnly: true })
  }
  async getBySubmissionId(submissionId: string): Promise<WorkerTask | undefined> { return this.call('getBySubmissionId', { submissionId }) }
  async getArchivedTasks(): Promise<WorkerTask[]> { return this.call('getArchivedTasks') }
  async archiveTask(id: string): Promise<boolean> { return this.call('archiveTask', { id }) }
  async archiveAllCompleted(): Promise<number> { return this.call('archiveAllCompleted') }
  async restoreTask(id: string): Promise<boolean> { return this.call('restoreTask', { id }) }
  async start(input: Record<string, unknown>): Promise<WorkerTask> { return this.call('start', input) }
  async continueTask(id: string, prompt: string, mode?: string, forceHandoff = false, turnLimit?: unknown): Promise<WorkerTask> { return this.call('continueTask', { id, prompt, mode, forceHandoff, turnLimit }) }
  async cancel(id: string): Promise<WorkerTask> { return this.call('cancel', { id }) }
  async changes(id: string, runId?: string): Promise<unknown> { return this.call('changes', { id, runId }) }
  async updateConfig(updates: Partial<WorkerConfiguration>): Promise<any> { return this.call('updateConfig', { updates }) }
  async saveRule(id: string, content: string): Promise<any> { return this.call('saveRule', { id, content }) }

  private async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    try {
      return await this.rawCall<T>(method, params)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!['ENOENT', 'ECONNREFUSED'].includes(code ?? '')) throw error
      await this.ensureSupervisor()
      return this.rawCall<T>(method, params)
    }
  }

  private rawCall<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const request: SupervisorRequest = { id: randomUUID(), token: this.token, method, ...(params ? { params } : {}) }
    return new Promise<T>((resolveCall, rejectCall) => {
      const socket = connect(this.pipePath)
      let buffer = ''
      let size = 0
      let settled = false
      const finish = (error?: Error, result?: T) => {
        if (settled) return
        settled = true
        socket.destroy()
        if (error) rejectCall(error)
        else resolveCall(result as T)
      }
      socket.setTimeout(60_000, () => finish(new WorkerError('Worker supervisor request timed out', 504)))
      socket.once('error', (error) => finish(error))
      socket.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_MESSAGE_BYTES) return finish(new WorkerError('Worker supervisor response was too large', 502))
        buffer += chunk.toString('utf8')
        const newline = buffer.indexOf('\n')
        if (newline < 0) return
        try {
          const response = JSON.parse(buffer.slice(0, newline)) as SupervisorResponse
          if (response.id !== request.id) return finish(new WorkerError('Worker supervisor response did not match the request', 502))
          if (response.error) return finish(new WorkerError(response.error.message, response.error.status))
          finish(undefined, response.result as T)
        } catch {
          finish(new WorkerError('Worker supervisor returned invalid JSON', 502))
        }
      })
      socket.once('connect', () => socket.end(`${JSON.stringify(request)}\n`))
    })
  }
}
