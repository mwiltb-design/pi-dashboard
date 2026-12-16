import { route } from './worker-roster-service.js'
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
  roleId: string
  providerId?: string
  tier?: 'standard' | 'advanced'
  criteria?: string
  title: string
  prompt: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'rejected'
  taskId?: string
  evaluation?: PlanStepEvaluation
  startedAt?: string
  finishedAt?: string
}

export interface MultiStepPlan {
  id: string
  title: string
  status: 'idle' | 'running' | 'completed' | 'failed'
  steps: PlanStep[]
  createdAt: string
  updatedAt: string
}

export interface PlanStepInput {
  roleId?: string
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
          for (const step of this.plan.steps) {
            if (!step.tier && step.status !== 'completed') {
              if (step.roleId === 'jev') {
                step.roleId = 'reviewer'
                step.status = 'pending'
              }
              Object.assign(step, route(step.roleId))
              step.criteria = step.title
              Reflect.deleteProperty(step, 'model')
              Reflect.deleteProperty(step, 'thinkingLevel')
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

  async publishPlan(title: string, steps: PlanStepInput[]): Promise<MultiStepPlan> {
    if (this.plan?.steps.some(s => s.status === 'running')) throw new Error('Evaluate active work before publishing another plan')
    const planId = `plan-${Date.now()}`
    const now = new Date().toISOString()

    const planSteps: PlanStep[] = steps.map((s, index) => ({
      stepIndex: index + 1,
      ...route(s.roleId, s.providerId, s.tier),
      criteria: s.criteria || s.title,
      title: s.title || `Step ${index + 1}`,
      prompt: s.prompt || s.title,
      status: 'pending',
    }))

    this.plan = {
      id: planId,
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

    Object.assign(step, update)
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

  async overrideStep(
    stepIndex: number,
    override: { roleId?: string; providerId?: string; tier?: string; criteria?: string; prompt?: string; title?: string }
  ): Promise<MultiStepPlan> {
    if (!this.plan) throw new Error('No active plan to override')
    const step = this.plan.steps.find((s) => s.stepIndex === stepIndex)
    if (!step) throw new Error(`Step ${stepIndex} not found in plan`)

    if (step.status === 'completed' || step.status === 'running') throw new Error('Step is locked')
    Object.assign(step, override.roleId ? route(override.roleId) : route(step.roleId, override.providerId || step.providerId, override.tier || step.tier))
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
        this.plan.steps.some(s => s.stepIndex >= fromStepIndex && (s.status === 'completed' || s.status === 'running')))
      throw new Error('Only amend unfinished steps after evaluation')
    const keptSteps = this.plan.steps.filter((s) => s.stepIndex < fromStepIndex)
    const appendedSteps: PlanStep[] = newSteps.map((s, idx) => ({
      stepIndex: fromStepIndex + idx,
      ...route(s.roleId, s.providerId, s.tier),
      criteria: s.criteria || s.title,
      title: s.title || `Step ${fromStepIndex + idx}`,
      prompt: s.prompt || s.title,
      status: 'pending',
    }))

    this.plan.status = 'running'
    this.plan.steps = [...keptSteps, ...appendedSteps]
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
