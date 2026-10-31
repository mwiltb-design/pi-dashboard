import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { atomicWriteFile } from './durable-file.js'
import type {
  ExecutionDecision,
  ExecutionGoal,
  ExecutionSnapshot,
  ExecutionTask,
} from './execution-types.js'

interface ExecutionStore {
  schemaVersion: 1
  goals: ExecutionGoal[]
  activeGoalId?: string
}

export class ExecutionService extends EventEmitter {
  private goals: ExecutionGoal[] = []
  private activeGoalId?: string
  private writeQueue = Promise.resolve()

  constructor(private readonly storePath: string) {
    super()
  }

  async initialize(): Promise<void> {
    try {
      const data = await readFile(this.storePath, 'utf8')
      const parsed = JSON.parse(data) as ExecutionStore
      if (Array.isArray(parsed.goals)) {
        this.goals = parsed.goals
        this.activeGoalId = parsed.activeGoalId
      }
    } catch {
      // Initialize with empty store or clean baseline
      this.goals = []
      this.activeGoalId = undefined
      await this.save()
    }
  }

  getActiveGoal(): ExecutionGoal | undefined {
    if (this.activeGoalId) {
      const active = this.goals.find((g) => g.id === this.activeGoalId)
      if (active) return this.cloneGoal(active)
    }
    const executing = this.goals.find((g) => ['planning', 'executing', 'evaluating'].includes(g.status))
    return executing ? this.cloneGoal(executing) : undefined
  }

  getGoal(id: string): ExecutionGoal | undefined {
    const goal = this.goals.find((g) => g.id === id)
    return goal ? this.cloneGoal(goal) : undefined
  }

  listGoals(): ExecutionGoal[] {
    return this.goals.map((g) => this.cloneGoal(g))
  }

  async startGoal(params: {
    title: string
    description: string
    tasks: Array<{
      title: string
      objective: string
      providerId?: string
      mode?: 'research' | 'review' | 'implement'
      dependencies?: string[]
    }>
  }): Promise<ExecutionGoal> {
    const now = new Date().toISOString()
    const goalId = randomUUID()

    const tasks: ExecutionTask[] = params.tasks.map((t, index) => ({
      id: randomUUID(),
      seq: index + 1,
      title: t.title,
      objective: t.objective,
      dependencies: t.dependencies ?? (index > 0 ? [params.tasks[index - 1].title] : []),
      status: index === 0 ? 'running' : 'queued',
      providerId: t.providerId ?? 'codex-cli',
      mode: t.mode ?? 'implement',
      checks: [],
      changedFiles: [],
      retryCount: 0,
    }))

    const goal: ExecutionGoal = {
      id: goalId,
      title: params.title.trim(),
      description: params.description.trim(),
      status: 'executing',
      progress: `Executing Task 1 of ${tasks.length}`,
      tasks,
      createdAt: now,
      updatedAt: now,
    }

    this.goals.unshift(goal)
    this.activeGoalId = goalId
    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async recordDecision(
    goalId: string,
    taskId: string,
    decisionInput: {
      verdict: 'accepted' | 'redo' | 'blocked'
      reason: string
      nextAction: string
    },
  ): Promise<ExecutionGoal> {
    const goal = this.goals.find((g) => g.id === goalId)
    if (!goal) throw new Error(`Execution goal '${goalId}' not found`)

    const task = goal.tasks.find((t) => t.id === taskId)
    if (!task) throw new Error(`Execution task '${taskId}' not found in goal '${goalId}'`)

    const now = new Date().toISOString()
    const v = String(decisionInput.verdict).toLowerCase()
    const normalizedVerdict: 'accepted' | 'redo' | 'blocked' =
      v === 'accept' || v === 'accepted' ? 'accepted' :
      v === 'reject' || v === 'redo' || v === 'retry' ? 'redo' : 'blocked'

    const decision: ExecutionDecision = {
      ...decisionInput,
      verdict: normalizedVerdict,
      evaluatedAt: now,
    }
    task.decision = decision

    if (normalizedVerdict === 'accepted') {
      task.status = 'accepted'
      task.finishedAt = now

      // Advance to next eligible task whose dependencies are satisfied
      const remaining = goal.tasks.filter((t) => t.status === 'queued')
      const nextTask = remaining.find((candidate) => {
        if (!candidate.dependencies.length) return true
        return candidate.dependencies.every((dep) => {
          const depTask = goal.tasks.find((t) => t.id === dep || t.title === dep)
          return !depTask || depTask.status === 'accepted'
        })
      })

      if (nextTask) {
        nextTask.status = 'running'
        nextTask.startedAt = now
        const acceptedCount = goal.tasks.filter((t) => t.status === 'accepted').length
        goal.progress = `Task ${nextTask.seq} of ${goal.tasks.length} in progress (${acceptedCount} accepted)`
      } else {
        const allAccepted = goal.tasks.every((t) => t.status === 'accepted')
        if (allAccepted) {
          goal.status = 'evaluating'
          goal.progress = `All ${goal.tasks.length} tasks accepted. Awaiting final goal evaluation.`
        }
      }
    } else if (decisionInput.verdict === 'redo') {
      task.retryCount += 1
      task.status = 'redo'
      goal.progress = `Task ${task.seq} requires correction (attempt ${task.retryCount + 1})`
    } else {
      task.status = 'blocked'
      goal.status = 'blocked'
      goal.progress = `Execution blocked on Task ${task.seq}: ${decisionInput.reason}`
    }

    goal.updatedAt = now
    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async updateTaskExecution(
    goalId: string,
    taskId: string,
    patch: Partial<ExecutionTask>,
  ): Promise<ExecutionGoal> {
    const goal = this.goals.find((g) => g.id === goalId)
    if (!goal) throw new Error(`Execution goal '${goalId}' not found`)

    const task = goal.tasks.find((t) => t.id === taskId)
    if (!task) throw new Error(`Execution task '${taskId}' not found in goal '${goalId}'`)

    Object.assign(task, patch)
    goal.updatedAt = new Date().toISOString()
    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async evaluateGoal(goalId: string, overallEvaluation: string): Promise<ExecutionGoal> {
    const goal = this.goals.find((g) => g.id === goalId)
    if (!goal) throw new Error(`Execution goal '${goalId}' not found`)

    const now = new Date().toISOString()
    goal.overallEvaluation = overallEvaluation
    goal.status = 'completed'
    goal.completedAt = now
    goal.updatedAt = now
    goal.progress = `Goal completed and verified against completion criteria.`

    if (this.activeGoalId === goalId) {
      this.activeGoalId = undefined
    }

    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async pauseGoal(goalId: string): Promise<ExecutionGoal> {
    const goal = this.goals.find((g) => g.id === goalId)
    if (!goal) throw new Error(`Execution goal '${goalId}' not found`)

    goal.status = 'paused'
    goal.progress = 'Execution paused by user.'
    goal.updatedAt = new Date().toISOString()
    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async resumeGoal(goalId: string): Promise<ExecutionGoal> {
    const goal = this.goals.find((g) => g.id === goalId)
    if (!goal) throw new Error(`Execution goal '${goalId}' not found`)

    goal.status = 'executing'
    const activeTask = goal.tasks.find((t) => t.status === 'running' || t.status === 'redo')
    goal.progress = activeTask
      ? `Resumed execution: Task ${activeTask.seq} of ${goal.tasks.length}`
      : `Resumed execution`
    goal.updatedAt = new Date().toISOString()
    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async revisePlan(
    goalId: string,
    newTasks: Array<{
      title: string
      objective: string
      providerId?: string
      mode?: 'research' | 'review' | 'implement'
      dependencies?: string[]
    }>,
  ): Promise<ExecutionGoal> {
    const goal = this.goals.find((g) => g.id === goalId)
    if (!goal) throw new Error(`Execution goal '${goalId}' not found`)

    const now = new Date().toISOString()
    // Keep already accepted tasks
    const acceptedTasks = goal.tasks.filter((t) => t.status === 'accepted')
    const startSeq = acceptedTasks.length + 1

    const additionalTasks: ExecutionTask[] = newTasks.map((t, index) => ({
      id: randomUUID(),
      seq: startSeq + index,
      title: t.title,
      objective: t.objective,
      dependencies: t.dependencies ?? [],
      status: index === 0 ? 'running' : 'queued',
      providerId: t.providerId ?? 'codex-cli',
      mode: t.mode ?? 'implement',
      checks: [],
      changedFiles: [],
      retryCount: 0,
    }))

    goal.tasks = [...acceptedTasks, ...additionalTasks]
    goal.status = 'executing'
    goal.progress = `Plan revised. Resuming with Task ${startSeq} of ${goal.tasks.length}`
    goal.updatedAt = now

    await this.save()
    this.emit('changed', this.cloneGoal(goal))
    return this.cloneGoal(goal)
  }

  async snapshot(): Promise<ExecutionSnapshot> {
    return {
      activeGoal: this.getActiveGoal(),
      history: this.goals.filter((g) => g.id !== this.activeGoalId).map((g) => this.cloneGoal(g)),
    }
  }

  private cloneGoal(goal: ExecutionGoal): ExecutionGoal {
    return JSON.parse(JSON.stringify(goal)) as ExecutionGoal
  }

  private async save(): Promise<void> {
    this.writeQueue = this.writeQueue
      .then(async () => {
        const payload: ExecutionStore = {
          schemaVersion: 1,
          goals: this.goals,
          activeGoalId: this.activeGoalId,
        }
        await atomicWriteFile(this.storePath, JSON.stringify(payload, null, 2))
      })
      .catch((error) => {
        console.error('Failed to save execution store:', error)
      })
    await this.writeQueue
  }
}
