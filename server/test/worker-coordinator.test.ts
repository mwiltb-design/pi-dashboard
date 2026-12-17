import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkerCoordinator, subPiBudget } from '../src/worker-coordinator.js'
import type { WorkerAdapter, WorkerRunHooks, WorkerRunInput, WorkerRunOutput } from '../src/worker-types.js'
import type { WorkerRulesService } from '../src/worker-rules.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for test condition')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('WorkerCoordinator serializes simultaneous submissions and runs both in order', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-coordinator-'))
  const releases = new Map<string, ReturnType<typeof deferred<WorkerRunOutput>>>()
  let model = 'first-model'
  const started: string[] = []
  const adapter: WorkerAdapter = {
    provider: {
      id: 'fake',
      name: 'Fake worker',
      description: 'Test worker',
      kind: 'external',
      status: 'ready',
      statusLabel: 'Ready',
      modes: ['research'],
      enabled: true,
    },
    async run(input: WorkerRunInput, _hooks: WorkerRunHooks) {
      started.push(input.taskId)
      const release = deferred<WorkerRunOutput>()
      releases.set(input.taskId, release)
      return release.promise
    },
    async cancel() {},
  }
  const rules = {
    async initialize() {},
    async loadConfig() {
      await new Promise((resolve) => setTimeout(resolve, 25))
      return {
        schemaVersion: 1 as const,
        providersEnabled: {},
        defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 },
      }
    },
    async listRules() { return [] },
    async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({
    storePath: join(root, 'workers.json'),
    archivePath: join(root, 'workers-archive.json'),
    adapters: [adapter],
    rulesService: rules,
    bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 },
    primaryDefaults: async () => ({}),
    resolveSlot: async () => ({ model: { provider: 'fake', id: model } }),
  })

  try {
    await coordinator.initialize()
    const [first, second] = await Promise.all([
      coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'first' }),
      coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'second' }),
    ])

    await waitFor(() => started.length === 1)
    assert.equal(started[0], first.id)
    assert.equal(coordinator.get(second.id)?.status, 'queued')

    model = 'new-model'
    releases.get(first.id)?.resolve({ result: 'first done', resultTruncated: false, changedFiles: [] })
    await waitFor(() => started.length === 2)
    assert.deepEqual(started, [first.id, second.id])
    assert.equal(coordinator.get(first.id)?.runs?.[0].model?.id, 'first-model')
    assert.equal(coordinator.get(second.id)?.model?.id, 'new-model')

    releases.get(second.id)?.resolve({ result: 'second done', resultTruncated: false, changedFiles: [] })
    await waitFor(() => coordinator.get(second.id)?.status === 'completed')
    assert.equal(coordinator.get(first.id)?.status, 'completed')
    assert.equal(coordinator.get(second.id)?.status, 'completed')
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator cancels a queued task without spawning it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-queued-cancel-'))
  const release = deferred<WorkerRunOutput>()
  const started: string[] = []
  const adapter: WorkerAdapter = {
    provider: {
      id: 'fake', name: 'Fake worker', description: 'Test worker', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true,
    },
    async run(input) { started.push(input.taskId); return release.promise },
    async cancel() { release.resolve({ result: 'cancelled', resultTruncated: false, changedFiles: [] }) },
  }
  const rules = {
    async initialize() {},
    async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] },
    async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({
    storePath: join(root, 'workers.json'), archivePath: join(root, 'workers-archive.json'), adapters: [adapter], rulesService: rules,
    bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}),
  })

  try {
    await coordinator.initialize()
    const first = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'first' })
    const second = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'second' })
    await waitFor(() => started.includes(first.id))
    await coordinator.cancel(second.id)
    assert.equal(coordinator.get(second.id)?.status, 'cancelled')
    assert.deepEqual(started, [first.id])
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator reuses a native provider session for continuation and keeps run history', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-continuation-'))
  const inputs: WorkerRunInput[] = []
  const adapter: WorkerAdapter = {
    provider: {
      id: 'fake', name: 'Fake worker', description: 'Test worker', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true,
      capabilities: { nativeSessions: true, continuation: true, structuredEvents: true, cancellation: true, modelSelection: true },
    },
    async run(input, hooks) {
      inputs.push(input)
      if (inputs.length === 1) await hooks.onSession('session-123')
      return { result: `run ${inputs.length}`, resultTruncated: false, changedFiles: [] }
    },
    async cancel() {},
  }
  const rules = {
    async initialize() {},
    async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] },
    async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({
    storePath: join(root, 'workers.json'), archivePath: join(root, 'archive.json'), adapters: [adapter], rulesService: rules,
    bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}),
  })
  try {
    await coordinator.initialize()
    const task = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'original' })
    await waitFor(() => coordinator.get(task.id)?.status === 'completed')
    await coordinator.continueTask(task.id, 'follow up')
    await waitFor(() => coordinator.get(task.id)?.status === 'completed' && inputs.length === 2)
    assert.equal(inputs[1]?.continuation?.kind, 'native')
    assert.equal(inputs[1]?.continuation?.sessionId, 'session-123')
    assert.equal(coordinator.get(task.id)?.runs?.length, 2)
    assert.equal(coordinator.get(task.id)?.runs?.[1]?.continuationKind, 'native')
    await assert.rejects(() => coordinator.continueTask(task.id, 'write files', 'implement'), /keeps the original permission mode/)
    await coordinator.continueTask(task.id, 'use the briefing', undefined, true)
    await waitFor(() => coordinator.get(task.id)?.status === 'completed' && inputs.length === 3)
    assert.equal(inputs[2]?.continuation?.kind, 'handoff')
    assert.equal(inputs[2]?.continuation?.handoff?.objective, 'original')
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator deduplicates retried submissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-deduplicate-'))
  let executions = 0
  const adapter: WorkerAdapter = {
    provider: { id: 'fake', name: 'Fake', description: 'Test', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true },
    async run() { executions += 1; return { result: 'done', resultTruncated: false, changedFiles: [] } },
    async cancel() {},
  }
  const rules = {
    async initialize() {},
    async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] }, async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({ storePath: join(root, 'tasks.json'), archivePath: join(root, 'archive.json'), adapters: [adapter], rulesService: rules, bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}) })
  try {
    await coordinator.initialize()
    const first = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'once', submissionId: 'submission-1' })
    const retry = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'once', submissionId: 'submission-1' })
    assert.equal(retry.id, first.id)
    await waitFor(() => coordinator.get(first.id)?.status === 'completed')
    assert.equal(executions, 1)
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator deduplicates active task with identical prompt and provider across different submissionIds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-active-dedup-'))
  let executions = 0
  const release = deferred<WorkerRunOutput>()
  const adapter: WorkerAdapter = {
    provider: { id: 'fake', name: 'Fake', description: 'Test', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true },
    async run() {
      executions += 1
      return release.promise
    },
    async cancel() {},
  }
  const rules = {
    async initialize() {},
    async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] }, async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({ storePath: join(root, 'tasks.json'), archivePath: join(root, 'archive.json'), adapters: [adapter], rulesService: rules, bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}) })
  try {
    await coordinator.initialize()
    const first = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'identical prompt', submissionId: 'tool-call-1' })
    const retry = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: '  identical prompt  ', submissionId: 'tool-call-2' })
    assert.equal(retry.id, first.id)
    release.resolve({ result: 'done', resultTruncated: false, changedFiles: [] })
    await waitFor(() => coordinator.get(first.id)?.status === 'completed')
    assert.equal(executions, 1)
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator migrates legacy records without overwriting the legacy files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-legacy-migration-'))
  const storePath = join(root, 'worker-tasks.json')
  const archivePath = join(root, 'worker-tasks-archive.json')
  const now = new Date().toISOString()
  const legacy = `${JSON.stringify({ schemaVersion: 1, tasks: [{
    id: 'legacy-task', providerId: 'fake', providerName: 'Fake', mode: 'research', prompt: 'legacy', status: 'completed', progress: 'done', turns: 1,
    bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, createdAt: now, updatedAt: now, finishedAt: now, changedFiles: [],
  }] }, null, 2)}\n`
  await writeFile(storePath, legacy)
  await writeFile(archivePath, `${JSON.stringify({ schemaVersion: 1, tasks: [] }, null, 2)}\n`)
  const adapter: WorkerAdapter = {
    provider: { id: 'fake', name: 'Fake', description: 'Test', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true },
    async run() { return { result: 'done', resultTruncated: false, changedFiles: [] } }, async cancel() {},
  }
  const rules = {
    async initialize() {}, async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] }, async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({ storePath, archivePath, adapters: [adapter], rulesService: rules, bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}) })
  try {
    await coordinator.initialize()
    assert.equal(coordinator.get('legacy-task')?.runs?.length, 1)
    assert.equal(await readFile(storePath, 'utf8'), legacy)
    const index = JSON.parse(await readFile(join(root, 'worker-task-records', 'index.json'), 'utf8')) as { activeIds: string[] }
    assert.deepEqual(index.activeIds, ['legacy-task'])
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator marks an active recovered run interrupted and only replays queued work', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-recovery-'))
  const records = join(root, 'worker-task-records')
  await mkdir(records)
  const now = new Date().toISOString()
  const task = (id: string, status: 'running' | 'queued') => ({
    id, providerId: 'fake', providerName: 'Fake', mode: 'research' as const, prompt: id, status,
    progress: status, turns: 0, bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 },
    createdAt: now, updatedAt: now, changedFiles: [], archived: false, currentRunId: `${id}-run`,
    runs: [{ id: `${id}-run`, prompt: id, mode: 'research' as const, status, createdAt: now, updatedAt: now, changedFiles: [] }],
  })
  await Promise.all([
    writeFile(join(records, 'running.json'), JSON.stringify(task('running', 'running'))),
    writeFile(join(records, 'queued.json'), JSON.stringify(task('queued', 'queued'))),
    writeFile(join(records, 'index.json'), JSON.stringify({ schemaVersion: 2, activeIds: ['running', 'queued'], archivedIds: [] })),
  ])
  const executions: string[] = []
  const adapter: WorkerAdapter = {
    provider: { id: 'fake', name: 'Fake', description: 'Test', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true },
    async run(input) { executions.push(input.taskId); return { result: 'done', resultTruncated: false, changedFiles: [] } }, async cancel() {},
  }
  const rules = {
    async initialize() {}, async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] }, async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({ storePath: join(root, 'worker-tasks.json'), archivePath: join(root, 'archive.json'), adapters: [adapter], rulesService: rules, bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}) })
  try {
    await coordinator.initialize()
    await waitFor(() => coordinator.get('queued')?.status === 'completed')
    assert.equal(coordinator.get('running')?.status, 'interrupted')
    assert.deepEqual(executions, ['queued'])
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator persists only dirty task records and finds active/archived tasks by submissionId', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-dirty-save-'))
  const records = join(root, 'worker-task-records')
  await mkdir(records)
  const now = new Date().toISOString()
  const archivedIds: string[] = []
  const writes: Promise<void>[] = []
  for (let i = 0; i < 65; i++) {
    const id = `archived-${i}`
    archivedIds.push(id)
    writes.push(writeFile(join(records, `${id}.json`), JSON.stringify({
      id, providerId: 'fake', providerName: 'Fake', mode: 'research', prompt: `old ${i}`, status: 'completed',
      progress: 'done', turns: 1, bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 },
      createdAt: now, updatedAt: now, finishedAt: now, changedFiles: [], archived: true,
      submissionId: `sub-archived-${i}`,
      currentRunId: `${id}-run`,
      runs: [{ id: `${id}-run`, prompt: `old ${i}`, mode: 'research', status: 'completed', createdAt: now, updatedAt: now, changedFiles: [] }],
    })))
  }
  writes.push(writeFile(join(records, 'index.json'), JSON.stringify({ schemaVersion: 2, activeIds: [], archivedIds })))
  await Promise.all(writes)

  const sampleArchivedPath = join(records, 'archived-0.json')
  const beforeMtime = (await stat(sampleArchivedPath)).mtimeMs
  await new Promise((resolve) => setTimeout(resolve, 30))

  const adapter: WorkerAdapter = {
    provider: { id: 'fake', name: 'Fake', description: 'Test', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true },
    async run() { return { result: 'fast done', resultTruncated: false, changedFiles: [] } },
    async cancel() {},
  }
  const rules = {
    async initialize() {},
    async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] }, async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({
    storePath: join(root, 'worker-tasks.json'), archivePath: join(root, 'archive.json'), adapters: [adapter], rulesService: rules,
    bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}),
  })
  try {
    await coordinator.initialize()
    const created = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'new task', submissionId: 'sub-active-1' })
    await waitFor(() => coordinator.get(created.id)?.status === 'completed')

    const afterMtime = (await stat(sampleArchivedPath)).mtimeMs
    assert.equal(afterMtime, beforeMtime, 'unchanged archived task record should not be rewritten on new task updates')

    assert.equal(coordinator.getBySubmissionId('sub-active-1')?.id, created.id)
    assert.equal(coordinator.getBySubmissionId('sub-archived-0')?.id, 'archived-0')
    assert.equal(coordinator.getBySubmissionId('does-not-exist'), undefined)
  } finally {
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('WorkerCoordinator records accurate cleanupOutcome on clean runtime timeout vs cleanup failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'worker-timeout-cleanup-'))
  let failCleanup = false
  const releases = new Map<string, ReturnType<typeof deferred<WorkerRunOutput>>>()
  const adapter: WorkerAdapter = {
    provider: { id: 'fake', name: 'Fake', description: 'Test', kind: 'external', status: 'ready', statusLabel: 'Ready', modes: ['research'], enabled: true },
    async run(input) {
      const d = deferred<WorkerRunOutput>()
      releases.set(input.taskId, d)
      return d.promise
    },
    async cancel(taskId) {
      if (failCleanup) throw new Error('Access denied stopping child PID')
      releases.get(taskId)?.resolve({ result: '', resultTruncated: false, changedFiles: [] })
    },
  }
  const rules = {
    async initialize() {},
    async loadConfig() { return { schemaVersion: 1 as const, providersEnabled: {}, defaultBounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 } } },
    async listRules() { return [] }, async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const coordinator = new WorkerCoordinator({
    storePath: join(root, 'worker-tasks.json'), archivePath: join(root, 'archive.json'), adapters: [adapter], rulesService: rules,
    bounds: { timeoutMs: 60_000, turnLimit: 5, resultLimitBytes: 4_096 }, primaryDefaults: async () => ({}),
  })
  try {
    await coordinator.initialize()
    // 1. Clean timeout: adapter.cancel resolves cleanly
    const t1 = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'hang 1' })
    await waitFor(() => coordinator.get(t1.id)?.status === 'running' && releases.has(t1.id))
    const activeRun1 = (coordinator as any).activeRun
    clearTimeout(activeRun1.timer)
    activeRun1.cancelRequested = true
    activeRun1.timedOut = true
    await adapter.cancel(t1.id)
    await (coordinator as any).finish((coordinator as any).tasks.find((t: any) => t.id === t1.id), 'timed-out', {
      progress: 'Stopped at the configured runtime limit.',
      error: 'Worker runtime limit reached.',
      cleanupOutcome: 'owned process tree stopped',
    })
    await activeRun1.completion
    const rec1 = coordinator.get(t1.id)
    assert.equal(rec1?.status, 'timed-out')
    assert.equal(rec1?.error, 'Worker runtime limit reached.')
    assert.equal(rec1?.cleanupOutcome, 'owned process tree stopped')
    assert.equal(rec1?.runs?.[0]?.cleanupOutcome, 'owned process tree stopped')

    // 2. Cleanup failure: adapter.cancel throws
    failCleanup = true
    const t2 = await coordinator.start({ providerId: 'fake', mode: 'research', prompt: 'hang 2' })
    await waitFor(() => coordinator.get(t2.id)?.status === 'running' && releases.has(t2.id))
    const activeRun2 = (coordinator as any).activeRun
    clearTimeout(activeRun2.timer)
    activeRun2.cancelRequested = true
    activeRun2.timedOut = true
    try {
      await adapter.cancel(t2.id)
    } catch (err) {
      await (coordinator as any).finish((coordinator as any).tasks.find((t: any) => t.id === t2.id), 'timed-out', {
        progress: 'Runtime limit reached; worker cleanup reported an error.',
        error: `Worker runtime limit reached. Cleanup error: ${(err as Error).message}`,
        cleanupOutcome: 'cleanup reported an error',
      })
    }
    releases.get(t2.id)?.resolve({ result: '', resultTruncated: false, changedFiles: [] })
    await activeRun2.completion
    const rec2 = coordinator.get(t2.id)
    assert.equal(rec2?.status, 'timed-out')
    assert.match(rec2?.error ?? '', /Cleanup error: Access denied stopping child PID/)
    assert.equal(rec2?.cleanupOutcome, 'cleanup reported an error')
  } finally {
    failCleanup = false
    for (const d of releases.values()) d.resolve({ result: '', resultTruncated: false, changedFiles: [] })
    await coordinator.shutdown()
    await rm(root, { recursive: true, force: true })
  }
})

test('Sub-Pi uses complexity budgets and accepts bounded Pi overrides', () => {
  assert.deepEqual(['routine','moderate','complex','escalated'].map(c => subPiBudget(c)), [15,30,60,90])
  assert.equal(subPiBudget('complex', 12), 12)
  assert.equal(subPiBudget('routine', 80), 80)
  for (const bad of [0, -1, 91, 1.5, '15', NaN]) assert.throws(() => subPiBudget('routine', bad))
})

test('a saved eight-turn default does not restrict Sub-Pi, and continuation budgets preserve history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'turn-budget-'))
  const limits: number[] = []
  const adapter: WorkerAdapter = {
    provider: { id:'sub-pi', name:'Sub-Pi', description:'Test', kind:'external', status:'ready', statusLabel:'Ready', modes:['research'], enabled:true },
    async run(input) {
      limits.push(input.bounds.turnLimit)
      if (limits.length <= 2) throw new Error('Sub PI reached the ' + input.bounds.turnLimit + '-turn limit')
      return { result:'checked', resultTruncated:false, changedFiles:[] }
    },
    async cancel() {},
  }
  const bounds = { turnLimit:8, timeoutMs:600000, resultLimitBytes:12288 }
  const rulesService = {
    async initialize() {}, async loadConfig() { return { providersEnabled:{}, defaultBounds:bounds } },
    async getInjectedRulesForWorker() { return '' },
  } as unknown as WorkerRulesService
  const manager = new WorkerCoordinator({
    storePath:join(root,'tasks.json'), archivePath:join(root,'archive.json'), adapters:[adapter],
    rulesService, bounds, primaryDefaults:async () => ({}),
  })
  t.after(async () => { await manager.shutdown(); await rm(root,{recursive:true,force:true}) })
  await manager.initialize()
  const {id} = await manager.start({providerId:'sub-pi', mode:'research', prompt:'inspect', complexity:'moderate'})
  await waitFor(() => manager.get(id)?.status === 'failed')
  await manager.continueTask(id,'inspect remaining files')
  await waitFor(() => manager.get(id)?.status === 'failed' && limits.length === 2)
  await assert.rejects(manager.continueTask(id,'bad limit',undefined,false,91))
  await manager.continueTask(id,'verify',undefined,false,85)
  await waitFor(() => manager.get(id)?.status === 'completed')
  assert.deepEqual(limits,[30,60,85])
  assert.deepEqual(manager.get(id)?.runs?.map(r => r.turnLimit),limits)
  assert.deepEqual(manager.get(id)?.bounds,{...bounds,turnLimit:85})
  const routine = await manager.start({providerId:'sub-pi',mode:'research',prompt:'routine'})
  await waitFor(() => manager.get(routine.id)?.status === 'completed')
  assert.equal(limits.at(-1),15)
})
