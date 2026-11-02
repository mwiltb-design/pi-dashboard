import { useState, useEffect } from 'react'
import type { WorkerTask } from '../hooks/useWorkers'
import { useWorkerRoster, type WorkerRoleId } from '../hooks/useWorkerRoster'

export interface PlanStep {
  id: string
  stepIndex: number
  roleId: WorkerRoleId
  title: string
  prompt: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  taskId?: string
}

export interface MultiStepPlan {
  id: string
  title: string
  description?: string
  status: 'idle' | 'running' | 'completed' | 'failed'
  steps: PlanStep[]
  createdAt: string
  updatedAt: string
}

interface PlanGraphCardProps {
  tasks: WorkerTask[]
  onSelectTaskId: (taskId: string) => void
  onStartTask: (input: { role?: string; providerId?: string; prompt: string; mode?: 'research' | 'review' | 'implement' }) => Promise<boolean>
}

const DEFAULT_TEMPLATES: Record<string, { title: string; description: string; steps: Array<{ roleId: WorkerRoleId; title: string; prompt: string }> }> = {
  standard: {
    title: 'Standard Implementation Pipeline',
    description: 'Autonomous sequence: reconnaissance scout -> implementation coder -> code reviewer',
    steps: [
      { roleId: 'scout', title: '1. Reconnaissance & Scope', prompt: 'Explore the codebase, inspect relevant files, and locate all touchpoints for this change.' },
      { roleId: 'coder', title: '2. Code Implementation', prompt: 'Implement the changes according to findings, editing the necessary project files and ensuring consistency.' },
      { roleId: 'reviewer', title: '3. Adversarial Review', prompt: 'Review all git changes made, inspect diffs for edge cases, security regressions, or logic errors.' },
    ],
  },
  deep: {
    title: 'Full Engineering & Documentation',
    description: 'Thorough workflow with planning, implementation, verification, and documentation',
    steps: [
      { roleId: 'planner', title: '1. Architecture & Plan', prompt: 'Synthesize project architecture and detail step-by-step implementation milestones.' },
      { roleId: 'coder', title: '2. Implementation', prompt: 'Apply the architectural plan by modifying and implementing required files.' },
      { roleId: 'reviewer', title: '3. Code Review & QA', prompt: 'Conduct thorough review against requirements, verifying syntax and edge cases.' },
      { roleId: 'scribe', title: '4. Documentation & Summary', prompt: 'Summarize work completed, update relevant docs, and record change log.' },
    ],
  },
}

export function PlanGraphCard({ tasks, onSelectTaskId, onStartTask }: PlanGraphCardProps) {
  const { snapshot: rosterSnapshot } = useWorkerRoster()
  const roles = rosterSnapshot?.roles ?? []

  const [plan, setPlan] = useState<MultiStepPlan | null>(() => {
    try {
      const saved = localStorage.getItem('foci_active_plan')
      if (saved) return JSON.parse(saved) as MultiStepPlan
    } catch {
      // Ignore parse errors
    }
    return null
  })

  const [isEditing, setIsEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftSteps, setDraftSteps] = useState<Array<{ roleId: WorkerRoleId; title: string; prompt: string }>>([])
  const [isExecuting, setIsExecuting] = useState(false)

  // Persist plan state to localStorage
  useEffect(() => {
    if (plan) {
      localStorage.setItem('foci_active_plan', JSON.stringify(plan))
    } else {
      localStorage.removeItem('foci_active_plan')
    }
  }, [plan])

  // Sync plan step statuses with live worker tasks
  useEffect(() => {
    if (!plan || plan.steps.length === 0) return

    let changed = false
    const nextSteps = plan.steps.map((step) => {
      if (!step.taskId) return step
      const liveTask = tasks.find((t) => t.id === step.taskId)
      if (!liveTask) return step

      let nextStatus: PlanStep['status'] = step.status
      if (liveTask.status === 'running' || liveTask.status === 'starting' || liveTask.status === 'queued') {
        nextStatus = 'running'
      } else if (liveTask.status === 'completed') {
        nextStatus = 'completed'
      } else if (liveTask.status === 'failed' || liveTask.status === 'timed-out' || liveTask.status === 'cancelled') {
        nextStatus = 'failed'
      }

      if (nextStatus !== step.status) {
        changed = true
        return { ...step, status: nextStatus }
      }
      return step
    })

    if (changed) {
      const allCompleted = nextSteps.every((s) => s.status === 'completed')
      const hasFailed = nextSteps.some((s) => s.status === 'failed')
      const anyRunning = nextSteps.some((s) => s.status === 'running')

      const nextStatus = allCompleted ? 'completed' : hasFailed ? 'failed' : anyRunning ? 'running' : plan.status
      setPlan((prev) => prev ? { ...prev, steps: nextSteps, status: nextStatus, updatedAt: new Date().toISOString() } : null)
    }
  }, [tasks, plan])

  // Step calculations
  const totalSteps = plan?.steps.length ?? 0
  const completedSteps = plan?.steps.filter((s) => s.status === 'completed').length ?? 0
  const progressPercent = totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0

  const getRoleMeta = (roleId: WorkerRoleId) => {
    const matched = roles.find((r) => r.roleId === roleId)
    if (matched) return matched
    return {
      roleId,
      name: roleId.charAt(0).toUpperCase() + roleId.slice(1),
      icon: roleId === 'reviewer' || roleId === 'scribe' ? '⌥' : roleId === 'engineer' || roleId === 'jev' ? 'π' : '⚡',
      providerId: roleId === 'reviewer' || roleId === 'scribe' ? 'codex-cli' : roleId === 'engineer' || roleId === 'jev' ? 'sub-pi' : 'antigravity-cli',
      model: '',
    }
  }

  const handleLoadTemplate = (templateKey: keyof typeof DEFAULT_TEMPLATES) => {
    const tpl = DEFAULT_TEMPLATES[templateKey]
    if (!tpl) return
    setDraftTitle(tpl.title)
    setDraftSteps(tpl.steps.map((s) => ({ ...s })))
    setIsEditing(true)
  }

  const handleStartCustomPlan = () => {
    setDraftTitle('New Multi-Step Plan')
    setDraftSteps([
      { roleId: 'scout', title: 'Step 1: Reconnaissance', prompt: '' },
      { roleId: 'coder', title: 'Step 2: Implementation', prompt: '' },
      { roleId: 'reviewer', title: 'Step 3: Verification', prompt: '' },
    ])
    setIsEditing(true)
  }

  const handleSaveAndExecutePlan = async () => {
    if (!draftTitle.trim() || draftSteps.length === 0) return
    setIsExecuting(true)

    const newPlanId = `plan-${Date.now()}`
    const initialSteps: PlanStep[] = draftSteps.map((s, idx) => ({
      id: `${newPlanId}-s${idx + 1}`,
      stepIndex: idx + 1,
      roleId: s.roleId,
      title: s.title || `Step ${idx + 1}`,
      prompt: s.prompt || s.title,
      status: idx === 0 ? 'running' : 'pending',
    }))

    const newPlan: MultiStepPlan = {
      id: newPlanId,
      title: draftTitle,
      status: 'running',
      steps: initialSteps,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }

    setPlan(newPlan)
    setIsEditing(false)

    // Launch the first step
    const firstStep = initialSteps[0]
    try {
      await onStartTask({
        role: firstStep.roleId,
        prompt: `[Multi-Step Plan: ${draftTitle} - Step 1/${initialSteps.length}: ${firstStep.title}]\n\n${firstStep.prompt}`,
      })
    } finally {
      setIsExecuting(false)
    }
  }

  const handleClearPlan = () => {
    if (plan && plan.status === 'running' && !window.confirm('A multi-step plan is currently in progress. Clear it?')) {
      return
    }
    setPlan(null)
    setIsEditing(false)
  }

  // Standby State View (When no plan is active and not editing)
  if (!plan && !isEditing) {
    return (
      <div style={{
        background: '#141a21',
        border: '1px solid var(--line)',
        borderRadius: '10px',
        padding: '14px 18px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{
            width: '34px',
            height: '34px',
            borderRadius: '8px',
            background: 'rgba(99, 230, 190, 0.08)',
            border: '1px solid rgba(99, 230, 190, 0.25)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '16px',
            color: 'var(--accent, #63e6be)',
          }}>
            ⎇
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text)' }}>Multi-Step Plan Outline</span>
              <span style={{ fontSize: '10px', padding: '2px 6px', borderRadius: '4px', background: 'rgba(255, 255, 255, 0.06)', color: 'var(--muted)' }}>
                Standby
              </span>
            </div>
            <p style={{ margin: '3px 0 0', fontSize: '11px', color: 'var(--muted)', lineHeight: '1.4' }}>
              Only used for long multistep tasks. Single tasks run directly in the queue below.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => handleLoadTemplate('standard')}
            style={{
              padding: '6px 12px',
              fontSize: '11px',
              fontWeight: 500,
              background: 'var(--field)',
              color: 'var(--text)',
              border: '1px solid var(--line)',
              borderRadius: '6px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <span>⚡ Scout ➔ Coder ➔ Reviewer</span>
          </button>
          <button
            type="button"
            onClick={handleStartCustomPlan}
            style={{
              padding: '6px 12px',
              fontSize: '11px',
              fontWeight: 600,
              background: 'var(--accent, #63e6be)',
              color: '#0a1015',
              border: 'none',
              borderRadius: '6px',
              cursor: 'pointer',
            }}
          >
            + Create Multi-Step Plan
          </button>
        </div>
      </div>
    )
  }

  // Plan Editor View
  if (isEditing) {
    return (
      <div style={{
        background: '#141a21',
        border: '1px solid var(--line)',
        borderRadius: '10px',
        padding: '16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <span style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--muted)', fontWeight: 600 }}>Configure Multi-Step Workflow</span>
            <h3 style={{ margin: '4px 0 0', fontSize: '15px', color: 'var(--text)' }}>Plan Outline & Steps</h3>
          </div>
          <button
            type="button"
            onClick={() => setIsEditing(false)}
            style={{ background: 'transparent', border: 'none', color: 'var(--muted)', cursor: 'pointer', fontSize: '12px' }}
          >
            ✕ Cancel
          </button>
        </div>

        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: 'var(--muted)' }}>
          <span>Overall Plan Title:</span>
          <input
            type="text"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="e.g. Full-Stack Feature Refactor & Verification"
            style={{
              padding: '8px 12px',
              background: 'var(--field)',
              border: '1px solid var(--line)',
              borderRadius: '6px',
              color: 'var(--text)',
              fontSize: '12px',
            }}
          />
        </label>

        {/* Steps List */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text)' }}>Execution Sequence:</span>
          {draftSteps.map((s, idx) => {
            return (
              <div
                key={idx}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '32px 140px 1fr 32px',
                  gap: '8px',
                  alignItems: 'center',
                  background: 'var(--field)',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--line)',
                }}
              >
                <div style={{
                  width: '24px',
                  height: '24px',
                  borderRadius: '50%',
                  background: 'rgba(255, 255, 255, 0.08)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '11px',
                  fontWeight: 'bold',
                  color: 'var(--text)',
                }}>
                  {idx + 1}
                </div>

                <select
                  value={s.roleId}
                  onChange={(e) => {
                    const next = [...draftSteps]
                    next[idx].roleId = e.target.value as WorkerRoleId
                    setDraftSteps(next)
                  }}
                  style={{
                    padding: '6px 8px',
                    background: '#10161c',
                    color: 'var(--text)',
                    border: '1px solid var(--line)',
                    borderRadius: '4px',
                    fontSize: '11px',
                  }}
                >
                  <option value="scout">⚡ Scout (antigravity)</option>
                  <option value="planner">⚡ Planner (antigravity)</option>
                  <option value="coder">⚡ Coder (antigravity)</option>
                  <option value="reviewer">⌥ Reviewer (codex)</option>
                  <option value="scribe">⌥ Scribe (codex)</option>
                  <option value="engineer">π Engineer (sub-pi)</option>
                  <option value="jev">π Jev (sub-pi)</option>
                </select>

                <input
                  type="text"
                  value={s.title}
                  onChange={(e) => {
                    const next = [...draftSteps]
                    next[idx].title = e.target.value
                    setDraftSteps(next)
                  }}
                  placeholder={`Step ${idx + 1} description / goal...`}
                  style={{
                    padding: '6px 10px',
                    background: '#10161c',
                    color: 'var(--text)',
                    border: '1px solid var(--line)',
                    borderRadius: '4px',
                    fontSize: '11px',
                  }}
                />

                <button
                  type="button"
                  disabled={draftSteps.length <= 1}
                  onClick={() => setDraftSteps(draftSteps.filter((_, i) => i !== idx))}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: draftSteps.length <= 1 ? 'var(--line)' : 'var(--warning, #ff6b6b)',
                    cursor: draftSteps.length <= 1 ? 'default' : 'pointer',
                    fontSize: '14px',
                  }}
                  title="Remove step"
                >
                  ✕
                </button>
              </div>
            )
          })}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px' }}>
          <button
            type="button"
            onClick={() => setDraftSteps([...draftSteps, { roleId: 'reviewer', title: `Step ${draftSteps.length + 1}`, prompt: '' }])}
            style={{
              padding: '5px 10px',
              fontSize: '11px',
              background: 'transparent',
              border: '1px dashed var(--line)',
              borderRadius: '4px',
              color: 'var(--muted)',
              cursor: 'pointer',
            }}
          >
            + Add Another Step
          </button>

          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              style={{
                padding: '6px 12px',
                fontSize: '11px',
                background: 'transparent',
                border: '1px solid var(--line)',
                borderRadius: '6px',
                color: 'var(--text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isExecuting || !draftTitle.trim() || draftSteps.length === 0}
              onClick={handleSaveAndExecutePlan}
              style={{
                padding: '6px 16px',
                fontSize: '11px',
                fontWeight: 600,
                background: 'var(--accent, #63e6be)',
                color: '#0a1015',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
              }}
            >
              {isExecuting ? 'Starting Plan...' : '▶ Start Multi-Step Plan'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Active Multi-Step Plan View (Graph Layout + Task Completion Bar)
  return (
    <div style={{
      background: '#141a21',
      border: '1px solid var(--line)',
      borderRadius: '10px',
      overflow: 'hidden',
    }}>
      {/* Plan Header & Progress Bar */}
      <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--line)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--muted)', fontWeight: 600 }}>Plan Outline</span>
              <span style={{
                fontSize: '10px',
                padding: '2px 8px',
                borderRadius: '999px',
                fontWeight: 600,
                background: plan?.status === 'completed' ? 'rgba(99, 230, 190, 0.15)' : plan?.status === 'running' ? 'rgba(112, 165, 253, 0.15)' : 'rgba(255, 255, 255, 0.08)',
                color: plan?.status === 'completed' ? 'var(--accent, #63e6be)' : plan?.status === 'running' ? 'var(--blue, #70a5fd)' : 'var(--muted)',
                border: `1px solid ${plan?.status === 'completed' ? 'rgba(99, 230, 190, 0.3)' : plan?.status === 'running' ? 'rgba(112, 165, 253, 0.3)' : 'var(--line)'}`,
              }}>
                {plan?.status === 'completed' ? '✓ Completed' : plan?.status === 'running' ? '⚡ In Progress' : 'Idle'}
              </span>
            </div>
            <h2 style={{ margin: '3px 0 0', fontSize: '15px', color: 'var(--text)', fontWeight: 600 }}>
              {plan?.title}
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text)' }}>
              {completedSteps} of {totalSteps} steps completed ({progressPercent}%)
            </span>
            <button
              type="button"
              onClick={handleClearPlan}
              title="Clear current plan"
              style={{
                background: 'transparent',
                border: '1px solid var(--line)',
                borderRadius: '6px',
                padding: '4px 8px',
                fontSize: '11px',
                color: 'var(--muted)',
                cursor: 'pointer',
              }}
            >
              Clear
            </button>
          </div>
        </div>

        {/* Task Completion Progress Bar */}
        <div style={{
          width: '100%',
          height: '8px',
          background: 'rgba(255, 255, 255, 0.06)',
          borderRadius: '999px',
          overflow: 'hidden',
          marginTop: '6px',
        }}>
          <div style={{
            height: '100%',
            width: `${progressPercent}%`,
            background: plan?.status === 'completed'
              ? 'var(--accent, #63e6be)'
              : 'linear-gradient(90deg, #63e6be, #38d9a9)',
            borderRadius: '999px',
            transition: 'width 0.4s ease-in-out',
            boxShadow: progressPercent > 0 ? '0 0 8px rgba(99, 230, 190, 0.4)' : 'none',
          }} />
        </div>
      </div>

      {/* Plan Outline Graph Layout */}
      <div style={{
        padding: '16px 18px',
        overflowX: 'auto',
        background: '#0d1318',
      }}>
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          minWidth: 'max-content',
        }}>
          {plan?.steps.map((step, index) => {
            const roleMeta = getRoleMeta(step.roleId)
            const isCompleted = step.status === 'completed'
            const isRunning = step.status === 'running'
            const isFailed = step.status === 'failed'

            const borderColor = isCompleted
              ? 'rgba(99, 230, 190, 0.5)'
              : isRunning
                ? 'var(--accent, #63e6be)'
                : isFailed
                  ? 'var(--warning, #ff6b6b)'
                  : 'var(--line)'

            const bgGlow = isRunning
              ? 'rgba(99, 230, 190, 0.08)'
              : isCompleted
                ? 'rgba(99, 230, 190, 0.04)'
                : '#141a21'

            return (
              <div key={step.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {/* Step Node Card */}
                <div
                  onClick={() => {
                    if (step.taskId) onSelectTaskId(step.taskId)
                  }}
                  style={{
                    width: '210px',
                    padding: '12px',
                    borderRadius: '8px',
                    background: bgGlow,
                    border: `1px solid ${borderColor}`,
                    cursor: step.taskId ? 'pointer' : 'default',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    boxShadow: isRunning ? '0 0 12px rgba(99, 230, 190, 0.2)' : 'none',
                    transition: 'all 0.2s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    {/* Role Pill */}
                    <div style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '2px 7px',
                      borderRadius: '4px',
                      background: 'rgba(255, 255, 255, 0.06)',
                      fontSize: '10.5px',
                      fontWeight: 600,
                      color: isRunning ? 'var(--accent, #63e6be)' : 'var(--text)',
                    }}>
                      <span>{roleMeta.icon}</span>
                      <span>{roleMeta.name}</span>
                    </div>

                    {/* Step Status Badge */}
                    <span style={{
                      fontSize: '10px',
                      fontWeight: 'bold',
                      color: isCompleted ? 'var(--accent, #63e6be)' : isRunning ? 'var(--blue, #70a5fd)' : isFailed ? 'var(--warning, #ff6b6b)' : 'var(--muted)',
                    }}>
                      {isCompleted ? '✓ Done' : isRunning ? '⚡ Running' : isFailed ? '⚠ Failed' : `Step ${step.stepIndex}`}
                    </span>
                  </div>

                  {/* Step Description */}
                  <div style={{
                    fontSize: '11px',
                    fontWeight: 500,
                    color: isCompleted ? 'var(--text)' : isRunning ? 'var(--text)' : 'var(--muted)',
                    lineHeight: '1.4',
                    maxHeight: '32px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}>
                    {step.title}
                  </div>

                  {/* Node footer / provider detail */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '2px' }}>
                    <small style={{ fontSize: '9.5px', color: 'var(--muted)', fontFamily: 'monospace' }}>
                      {roleMeta.providerId}
                    </small>
                    {step.taskId && (
                      <span style={{ fontSize: '9px', color: 'var(--blue, #70a5fd)' }}>
                        Inspect ↗
                      </span>
                    )}
                  </div>
                </div>

                {/* Arrow Connector between nodes */}
                {index < (plan?.steps.length ?? 0) - 1 && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: isCompleted ? 'var(--accent, #63e6be)' : 'var(--line)',
                    fontSize: '16px',
                    padding: '0 4px',
                    userSelect: 'none',
                  }}>
                    →
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
