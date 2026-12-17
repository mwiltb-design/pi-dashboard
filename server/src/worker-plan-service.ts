import type { WorkerTask } from './worker-types.js'
import type { Family, TaskType } from './worker-roster-types.js'
import { familyOf, independent, taskMode } from './worker-roster-service.js'
import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import { atomicWriteFile } from './durable-file.js'

export interface PlanStepEvaluation {
  verdict: 'approve' | 'reject' | 'modify'
  notes?: string
}

export interface PlanStep {
  stepIndex: number
  taskType: TaskType
  web?: boolean
  modelId?: string
  reviewOf?: Family
  providerId?: string
  tier?: 'standard' | 'advanced'
  criteria?: string
  title: string
  prompt: string
  status: 'pending' | 'running' | 'awaiting-pi' | 'completed' | 'failed' | 'rejected'
  runId?: string
  failure?: string
  taskId?: string
  evaluation?: PlanStepEvaluation
  startedAt?: string
  finishedAt?: string
}

export type Complexity = 'moderate' | 'complex' | 'escalated'
export interface MultiStepPlan {
  complexity: Complexity
  id: string
  title: string
  status: 'idle' | 'running' | 'completed' | 'failed'
  steps: PlanStep[]
  createdAt: string
  updatedAt: string
}

export interface PlanStepInput {
  taskType?: TaskType
  web?: boolean
  providerId?: string
  tier?: 'standard' | 'advanced'
  criteria?: string
  title: string
  prompt?: string
}

export class WorkerPlanService extends EventEmitter {
  private plan: MultiStepPlan | null = null

  constructor(private readonly planFilePath: string) {
    super()
  }

  async initialize(): Promise<void> {
    await mkdir(dirname(this.planFilePath), { recursive: true })
    if (existsSync(this.planFilePath)) {
      try {
        const raw = readFileSync(this.planFilePath, 'utf8')
        const parsed = JSON.parse(raw) as { plan: MultiStepPlan | null }
        if (parsed && parsed.plan && Array.isArray(parsed.plan.steps)) {
          this.plan = parsed.plan
          this.plan.complexity ??= 'moderate'
          const legacy: Record<string, TaskType> = { scout: 'research', planner: 'plan', reviewer: 'review', jev: 'review' }
          for (const step of this.plan.steps) {
            if (!step.taskType) {
              step.taskType = legacy[Reflect.get(step, 'roleId')] ?? 'implement'
              if (step.status === 'pending') {
                delete step.providerId
                delete step.tier
              }
              for (const key of ['roleId','model','thinkingLevel']) Reflect.deleteProperty(step, key)
            }
          }
        }
      } catch (err) {
        console.error('Failed to load worker-plan.json:', err)
      }
    }
  }

  snapshot(): MultiStepPlan | null {
    if (!this.plan) return null
    return {
      ...this.plan,
      steps: this.plan.steps.map((s) => ({ ...s, evaluation: s.evaluation ? { ...s.evaluation } : undefined })),
    }
  }

  async syncTask(task: Pick<WorkerTask, 'id' | 'currentRunId' | 'status' | 'error' | 'finishedAt' | 'startedAt'>, continued = false) {
    const step = this.plan?.steps.find(s => s.taskId === task.id && s.status !== 'completed')
    if (!step) return
    if (continued) {
      await this.updateStep(step.stepIndex, {
        status: 'running', runId: task.currentRunId, evaluation: undefined, failure: undefined,
        startedAt: task.startedAt, finishedAt: undefined,
      })
      return
    }
    // A delayed poll from an earlier attempt must not overwrite a continuation.
    if (step.status !== 'running' || (step.runId && task.currentRunId !== step.runId)) return
    if (!['failed', 'cancelled', 'timed-out', 'interrupted', 'completed'].includes(task.status)) return
    const success = task.status === 'completed'
    await this.updateStep(step.stepIndex, {
      status: success ? 'awaiting-pi' : 'failed',
      runId: task.currentRunId,
      failure: success ? undefined : (task.error || task.status).slice(0, 500),
      finishedAt: task.finishedAt ?? new Date().toISOString(),
    })
  }

  async publishPlan(title: string, steps: PlanStepInput[], complexity: unknown = 'moderate'): Promise<MultiStepPlan> {
    if (complexity !== 'moderate' && complexity !== 'complex' && complexity !== 'escalated') throw new Error('Invalid complexity')
    if (!steps.length) throw new Error('A board needs at least one objective')
    if (this.plan?.steps.some(s => s.status === 'running' || s.status === 'awaiting-pi')) throw new Error('Evaluate active work before publishing another plan')
    for (const s of steps) taskMode(s.taskType ?? 'implement')
    const planId = `plan-${Date.now()}`
    const now = new Date().toISOString()

    const planSteps: PlanStep[] = steps.map((s, index) => ({
      stepIndex: index + 1,
      taskType: s.taskType ?? 'implement', web: s.web,
      providerId: s.providerId, tier: s.tier,
      criteria: s.criteria || s.title,
      title: s.title || `Step ${index + 1}`,
      prompt: s.prompt || s.title,
      status: 'pending',
    }))

    this.plan = {
      id: planId, complexity,
      title: title || 'Multi-Step Execution Plan',
      status: planSteps.length > 0 ? 'running' : 'idle',
      steps: planSteps,
      createdAt: now,
      updatedAt: now,
    }

    await this.persist()
    this.emit('changed', this.snapshot())
    return this.snapshot()!
  }

  async updateStep(stepIndex: number, update: Partial<PlanStep>): Promise<MultiStepPlan> {
    if (!this.plan) throw new Error('No active plan to update')
    const step = this.plan.steps.find((s) => s.stepIndex === stepIndex)
    if (!step) throw new Error(`Step ${stepIndex} not found in plan`)

    if (step.status === 'completed') throw new Error('Accepted steps are locked')
    if (update.status === 'completed' && step.reviewOf && !independent(step.reviewOf, update.providerId || step.providerId || '', update.modelId))
      throw new Error('This review must come from an independent model family')
    if (update.status === 'completed' && this.plan.complexity === 'complex' && step.taskType !== 'review' && !familyOf(update.modelId))
      throw new Error('Cannot confirm model family for complex work')
    Object.assign(step, update)
    this.ensureReview()
    this.plan.updatedAt = new Date().toISOString()

    // Recompute overall plan status
    const allCompleted = this.plan.steps.every((s) => s.status === 'completed')
    const hasFailed = this.plan.steps.some((s) => s.status === 'failed' || s.status === 'rejected')

    if (allCompleted) this.plan.status = 'completed'
    else if (hasFailed) this.plan.status = 'failed'
    else this.plan.status = 'running'

    await this.persist()
    this.emit('changed', this.snapshot())
    return this.snapshot()!
  }

  // Group implementation steps by family so one review can cover several changes.
  private ensureReview() {
    const plan = this.plan
    if (!plan || plan.complexity !== 'complex') return
    const work = plan.steps.filter(s => s.taskType !== 'review')
    if (!work.length || work.some(s => s.status !== 'completed')) return
    const changes = work.filter(s => s.taskType === 'implement')
    const targets = changes.length ? changes : [work[work.length - 1]]
    const last = work[work.length - 1].stepIndex
    const reviews = plan.steps.filter(s => s.stepIndex > last && s.taskType === 'review')
    for (const family of new Set(targets.map(s => familyOf(s.modelId)))) {
      if (!family || reviews.some(s => s.reviewOf === family)) continue
      const existing = reviews.find(s => !s.reviewOf && s.status === 'pending')
      if (existing) { existing.reviewOf = family; continue }
      const scope = targets.filter(s => familyOf(s.modelId) === family).map(s => s.title + ' — ' + s.criteria).join('\n')
      plan.steps.push({
        stepIndex: plan.steps.length + 1, taskType: 'review', reviewOf: family,
        title: 'Verify ' + family + ' work against the goal', status: 'pending',
        criteria: 'Independent findings and supporting evidence',
        prompt: ('Review ' + plan.title + ' against these criteria. Inspect relevant changes and checks. Report concise evidence and defects.\n' + scope).slice(0,8000),
      })
    }
  }

  async overrideStep(
    stepIndex: number,
    override: { taskType?: TaskType; web?: boolean; providerId?: string; tier?: string; criteria?: string; prompt?: string; title?: string }
  ): Promise<MultiStepPlan> {
    if (!this.plan) throw new Error('No active plan to override')
    const step = this.plan.steps.find((s) => s.stepIndex === stepIndex)
    if (!step) throw new Error(`Step ${stepIndex} not found in plan`)

    if (step.status === 'completed' || step.status === 'running' || step.status === 'awaiting-pi') throw new Error('Step is locked')
    if (override.taskType) {
      taskMode(override.taskType)
      if (step.reviewOf && override.taskType !== 'review') throw new Error('Independent review required')
      step.taskType = override.taskType
      step.web = false
    }
    if (override.web !== undefined) step.web = override.web
    if (override.providerId !== undefined) {
      step.providerId = override.providerId || undefined
      step.tier = override.tier === 'advanced' ? 'advanced' : override.providerId ? 'standard' : undefined
    }
    if (override.criteria) step.criteria = override.criteria
    if (override.prompt !== undefined) step.prompt = override.prompt
    if (override.title !== undefined) step.title = override.title

    this.plan.updatedAt = new Date().toISOString()
    await this.persist()
    this.emit('changed', this.snapshot())
    return this.snapshot()!
  }

  async amendRemainingSteps(fromStepIndex: number, newSteps: PlanStepInput[]): Promise<MultiStepPlan> {
    if (!this.plan) throw new Error('No active plan to amend')

    if (!Number.isInteger(fromStepIndex) || fromStepIndex < 1 || fromStepIndex > this.plan.steps.length + 1 ||
        this.plan.steps.some(s => s.stepIndex >= fromStepIndex && (s.status === 'completed' || s.status === 'running' || s.status === 'awaiting-pi')))
      throw new Error('Only amend unfinished steps after evaluation')
    for (const s of newSteps) taskMode(s.taskType ?? 'implement')
    const keptSteps = this.plan.steps.filter((s) => s.stepIndex < fromStepIndex)
    const appendedSteps: PlanStep[] = newSteps.map((s, idx) => ({
      stepIndex: fromStepIndex + idx,
      taskType: s.taskType ?? 'implement', web: s.web,
      providerId: s.providerId, tier: s.tier,
      criteria: s.criteria || s.title,
      title: s.title || `Step ${fromStepIndex + idx}`,
      prompt: s.prompt || s.title,
      status: 'pending',
    }))

    if (!appendedSteps.length) throw new Error('Supply replacement objectives')
    this.plan.status = 'running'
    this.plan.steps = [...keptSteps, ...appendedSteps]
    this.ensureReview()
    this.plan.updatedAt = new Date().toISOString()
    await this.persist()
    this.emit('changed', this.snapshot())
    return this.snapshot()!
  }

  async clearPlan(): Promise<void> {
    this.plan = null
    await this.persist()
    this.emit('changed', null)
  }

  private async persist(): Promise<void> {
    await atomicWriteFile(this.planFilePath, JSON.stringify({ plan: this.plan }, null, 2))
  }
}
