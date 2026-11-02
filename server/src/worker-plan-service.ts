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
  model?: string
  thinkingLevel?: string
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
  model?: string
  thinkingLevel?: string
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
    const planId = `plan-${Date.now()}`
    const now = new Date().toISOString()

    const planSteps: PlanStep[] = steps.map((s, index) => ({
      stepIndex: index + 1,
      roleId: s.roleId || 'coder',
      providerId: s.providerId,
      model: s.model,
      thinkingLevel: s.thinkingLevel,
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
    const hasRunning = this.plan.steps.some((s) => s.status === 'running')

    if (allCompleted) this.plan.status = 'completed'
    else if (hasFailed) this.plan.status = 'failed'
    else if (hasRunning) this.plan.status = 'running'

    await this.persist()
    this.emit('changed', this.snapshot())
    return this.snapshot()!
  }

  async overrideStep(
    stepIndex: number,
    override: { roleId?: string; providerId?: string; model?: string; thinkingLevel?: string; prompt?: string; title?: string }
  ): Promise<MultiStepPlan> {
    if (!this.plan) throw new Error('No active plan to override')
    const step = this.plan.steps.find((s) => s.stepIndex === stepIndex)
    if (!step) throw new Error(`Step ${stepIndex} not found in plan`)

    if (override.roleId) step.roleId = override.roleId
    if (override.providerId !== undefined) step.providerId = override.providerId || undefined
    if (override.model !== undefined) step.model = override.model || undefined
    if (override.thinkingLevel !== undefined) step.thinkingLevel = override.thinkingLevel || undefined
    if (override.prompt !== undefined) step.prompt = override.prompt
    if (override.title !== undefined) step.title = override.title

    this.plan.updatedAt = new Date().toISOString()
    await this.persist()
    this.emit('changed', this.snapshot())
    return this.snapshot()!
  }

  async amendRemainingSteps(fromStepIndex: number, newSteps: PlanStepInput[]): Promise<MultiStepPlan> {
    if (!this.plan) throw new Error('No active plan to amend')

    const keptSteps = this.plan.steps.filter((s) => s.stepIndex < fromStepIndex)
    const appendedSteps: PlanStep[] = newSteps.map((s, idx) => ({
      stepIndex: fromStepIndex + idx,
      roleId: s.roleId || 'coder',
      providerId: s.providerId,
      model: s.model,
      thinkingLevel: s.thinkingLevel,
      title: s.title || `Step ${fromStepIndex + idx}`,
      prompt: s.prompt || s.title,
      status: 'pending',
    }))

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
