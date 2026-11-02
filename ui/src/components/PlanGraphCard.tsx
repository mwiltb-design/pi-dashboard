import { useState, useEffect, useCallback } from 'react'
import type { WorkerTask } from '../hooks/useWorkers'
import { useWorkerRoster, type WorkerRoleId, type WorkerProviderId } from '../hooks/useWorkerRoster'
import { apiFetch } from '../api'

export interface PlanStepEvaluation {
  verdict: 'approve' | 'reject' | 'modify'
  notes?: string
}

export interface PlanStep {
  stepIndex: number
  roleId: string
  providerId?: WorkerProviderId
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

interface PlanGraphCardProps {
  tasks: WorkerTask[]
  onSelectTaskId: (taskId: string) => void
  onStartTask: (input: { role?: string; providerId?: string; prompt: string; mode?: 'research' | 'review' | 'implement' }) => Promise<boolean>
}

const DEFAULT_TEMPLATES: Record<string, { title: string; steps: Array<{ roleId: WorkerRoleId; title: string; prompt: string }> }> = {
  standard: {
    title: 'Standard Pipeline: Scout ➔ Coder ➔ Reviewer',
    steps: [
      { roleId: 'scout', title: '1. Reconnaissance & Scope', prompt: 'Explore the codebase, inspect relevant files, and locate all touchpoints for this change.' },
      { roleId: 'coder', title: '2. Code Implementation', prompt: 'Implement the changes according to findings, editing the necessary project files and ensuring consistency.' },
      { roleId: 'reviewer', title: '3. Adversarial Review', prompt: 'Review all git changes made, inspect diffs for edge cases, security regressions, or logic errors.' },
    ],
  },
  audit: {
    title: 'Audit & Scribe: Reviewer ➔ Scribe',
    steps: [
      { roleId: 'reviewer', title: '1. Code Review & QA', prompt: 'Review all recent git changes, check test suites and ensure stability.' },
      { roleId: 'scribe', title: '2. Documentation & Change Log', prompt: 'Summarize work completed, update relevant docs, and record changelog notes.' },
    ],
  },
}

export function PlanGraphCard({ tasks, onSelectTaskId, onStartTask }: PlanGraphCardProps) {
  const { snapshot: rosterSnapshot } = useWorkerRoster()
  const roles = rosterSnapshot?.roles ?? []
  const catalog = rosterSnapshot?.catalog ?? []

  const [plan, setPlan] = useState<MultiStepPlan | null>(null)
  const [loading, setLoading] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftSteps, setDraftSteps] = useState<Array<{ roleId: WorkerRoleId; title: string; prompt: string }>>([])
  const [isExecuting, setIsExecuting] = useState(false)

  // Step inspection and plan overview modals
  const [selectedStepForDetail, setSelectedStepForDetail] = useState<PlanStep | null>(null)
  const [showFullOverview, setShowFullOverview] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [isEditingStepPrompt, setIsEditingStepPrompt] = useState(false)
  const [stepEditPrompt, setStepEditPrompt] = useState('')

  // Fetch plan from server
  const fetchPlan = useCallback(async () => {
    try {
      const res = await apiFetch('/api/plan')
      if (res.ok) {
        const data = await res.json() as MultiStepPlan | null
        setPlan(data)
      }
    } catch {
      // Ignore network errors on unmount
    }
  }, [])

  useEffect(() => {
    void fetchPlan()
    const timer = setInterval(() => void fetchPlan(), 2500)
    return () => clearInterval(timer)
  }, [fetchPlan])

  // Step calculations
  const totalSteps = plan?.steps.length ?? 0
  const completedSteps = plan?.steps.filter((s) => s.status === 'completed').length ?? 0
  const progressPercent = totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0

  const getRoleMeta = (roleId: string) => {
    const matched = roles.find((r) => r.roleId === roleId || r.name.toLowerCase() === roleId.toLowerCase())
    if (matched) return matched
    return {
      roleId: roleId as WorkerRoleId,
      name: roleId.charAt(0).toUpperCase() + roleId.slice(1),
      icon: roleId === 'reviewer' || roleId === 'scribe' ? '⌥' : roleId === 'engineer' || roleId === 'jev' ? 'π' : '⚡',
      providerId: (roleId === 'reviewer' || roleId === 'scribe' ? 'codex-cli' : roleId === 'engineer' || roleId === 'jev' ? 'sub-pi' : 'antigravity-cli') as WorkerProviderId,
      model: '',
      thinkingLevel: 'none' as const,
      description: '',
      mode: 'implement' as const,
    }
  }

  // Handle user override on a specific step (role, provider, model, prompt, title)
  const handleStepOverride = async (stepIndex: number, override: { roleId?: string; providerId?: string; model?: string; prompt?: string; title?: string }) => {
    try {
      const res = await apiFetch(`/api/plan/step/${stepIndex}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(override),
      })
      if (res.ok) {
        const updated = await res.json() as MultiStepPlan
        setPlan(updated)
      }
    } catch (err) {
      console.error('Failed to override step:', err)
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

    try {
      const res = await apiFetch('/api/plan', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: draftTitle,
          steps: draftSteps,
        }),
      })

      if (res.ok) {
        const createdPlan = await res.json() as MultiStepPlan
        setPlan(createdPlan)
        setIsEditing(false)

        // Launch the first step into the worker queue
        const firstStep = createdPlan.steps[0]
        if (firstStep) {
          await onStartTask({
            role: firstStep.roleId,
            providerId: firstStep.providerId,
            prompt: `[Multi-Step Plan: ${createdPlan.title} - Step 1/${createdPlan.steps.length}: ${firstStep.title}]\n\n${firstStep.prompt}`,
          })
        }
      }
    } finally {
      setIsExecuting(false)
    }
  }

  const handleClearPlan = async () => {
    if (plan && plan.status === 'running' && !window.confirm('A multi-step plan is currently in progress. Clear it?')) {
      return
    }
    try {
      setLoading(true)
      await apiFetch('/api/plan', { method: 'DELETE' })
      setPlan(null)
      setIsEditing(false)
    } finally {
      setLoading(false)
    }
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
              Only used for long multistep tasks. Pi automatically populates this when planning, or launch a template below.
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

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text)', marginRight: '4px' }}>
              {completedSteps} of {totalSteps} steps completed ({progressPercent}%)
            </span>
            <button
              type="button"
              onClick={() => setShowFullOverview(true)}
              title="View full execution sequence and prompts for all steps"
              style={{
                background: 'var(--field)',
                border: '1px solid var(--line)',
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '11px',
                fontWeight: 600,
                color: 'var(--text)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
              }}
            >
              <span>📋 Full Plan Overview</span>
            </button>
            <button
              type="button"
              disabled={loading}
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
          alignItems: 'flex-start',
          gap: '8px',
          minWidth: 'max-content',
        }}>
          {plan?.steps.map((step, index) => {
            const roleMeta = getRoleMeta(step.roleId)
            const isCompleted = step.status === 'completed'
            const isRunning = step.status === 'running'
            const isFailed = step.status === 'failed' || step.status === 'rejected'

            const currentProviderId: WorkerProviderId = (step.providerId as WorkerProviderId) || roleMeta.providerId
            const availableModels = catalog.find((c) => c.providerId === currentProviderId)?.models ?? []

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
              <div key={step.stepIndex} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {/* Step Node Card */}
                <div
                  style={{
                    width: '240px',
                    padding: '12px',
                    borderRadius: '8px',
                    background: bgGlow,
                    border: `1px solid ${borderColor}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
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
                      {isCompleted ? '✓ Done' : isRunning ? '⚡ Running' : isFailed ? '⚠ Issue' : `Step ${step.stepIndex}`}
                    </span>
                  </div>

                  {/* Step Description */}
                  <div style={{
                    fontSize: '11px',
                    fontWeight: 500,
                    color: isCompleted ? 'var(--text)' : isRunning ? 'var(--text)' : 'var(--muted)',
                    lineHeight: '1.4',
                    maxHeight: '34px',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}>
                    {step.title}
                  </div>

                  {/* Inspector button to view full planned prompt & details */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedStepForDetail(step)
                      setIsEditingStepPrompt(false)
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '5px',
                      padding: '4px 8px',
                      borderRadius: '5px',
                      background: 'rgba(99, 230, 190, 0.08)',
                      border: '1px solid rgba(99, 230, 190, 0.25)',
                      color: 'var(--accent, #63e6be)',
                      fontSize: '10px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      width: '100%',
                      transition: 'background 0.15s ease',
                    }}
                    title="Inspect planned prompt and full instructions"
                  >
                    <span>👁 View Planned Prompt</span>
                  </button>

                  {/* Evaluation notes if available */}
                  {step.evaluation && (
                    <div style={{
                      padding: '4px 6px',
                      borderRadius: '4px',
                      background: step.evaluation.verdict === 'approve' ? 'rgba(99, 230, 190, 0.08)' : 'rgba(255, 107, 107, 0.08)',
                      border: `1px solid ${step.evaluation.verdict === 'approve' ? 'rgba(99, 230, 190, 0.2)' : 'rgba(255, 107, 107, 0.2)'}`,
                      fontSize: '9.5px',
                      color: step.evaluation.verdict === 'approve' ? 'var(--accent, #63e6be)' : 'var(--warning, #ff6b6b)',
                      lineHeight: '1.3',
                      maxHeight: '36px',
                      overflow: 'hidden',
                    }}>
                      <strong>Pi Verdict: {step.evaluation.verdict}</strong> · {step.evaluation.notes}
                    </div>
                  )}

                  {/* CLI and Model Picker Controls */}
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    paddingTop: '6px',
                    borderTop: '1px solid rgba(255, 255, 255, 0.06)',
                  }}>
                    {/* Role Dropdown */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                      <span style={{ fontSize: '9.5px', color: 'var(--muted)' }}>Role:</span>
                      <select
                        value={step.roleId}
                        onChange={(e) => void handleStepOverride(step.stepIndex, { roleId: e.target.value })}
                        style={{
                          fontSize: '10px',
                          padding: '2px 6px',
                          background: '#0d1318',
                          color: 'var(--text)',
                          border: '1px solid var(--line)',
                          borderRadius: '4px',
                          maxWidth: '170px',
                        }}
                      >
                        <option value="scout">⚡ Scout (research)</option>
                        <option value="planner">⚡ Planner (reasoning)</option>
                        <option value="coder">⚡ Coder (implement)</option>
                        <option value="reviewer">⌥ Reviewer (review)</option>
                        <option value="scribe">⌥ Scribe (doc/qa)</option>
                        <option value="engineer">π Engineer (implement)</option>
                        <option value="jev">π Jev (decision engine)</option>
                      </select>
                    </div>

                    {/* CLI Provider Dropdown */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                      <span style={{ fontSize: '9.5px', color: 'var(--muted)' }}>CLI:</span>
                      <select
                        value={currentProviderId}
                        onChange={(e) => void handleStepOverride(step.stepIndex, { providerId: e.target.value, model: '' })}
                        style={{
                          fontSize: '10px',
                          padding: '2px 6px',
                          background: '#0d1318',
                          color: 'var(--text)',
                          border: '1px solid var(--line)',
                          borderRadius: '4px',
                          maxWidth: '170px',
                        }}
                      >
                        <option value="antigravity-cli">⚡ antigravity-cli</option>
                        <option value="codex-cli">⌥ codex-cli</option>
                        <option value="sub-pi">π sub-pi</option>
                      </select>
                    </div>

                    {/* Model Picker Dropdown (Populated from live scanned catalog) */}
                    {availableModels.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px' }}>
                        <span style={{ fontSize: '9.5px', color: 'var(--muted)' }}>Model:</span>
                        <select
                          value={step.model || roleMeta.model || availableModels[0]?.id || ''}
                          onChange={(e) => void handleStepOverride(step.stepIndex, { model: e.target.value })}
                          style={{
                            fontSize: '9.5px',
                            padding: '2px 6px',
                            background: '#0d1318',
                            color: 'var(--text)',
                            border: '1px solid var(--line)',
                            borderRadius: '4px',
                            maxWidth: '170px',
                          }}
                        >
                          {availableModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name || m.id}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Live progress and Task Inspection Link */}
                  {step.taskId && (() => {
                    const liveTask = tasks.find((t) => t.id === step.taskId)
                    return (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', marginTop: '2px' }}>
                        {liveTask?.progress ? (
                          <span style={{ fontSize: '9px', color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {liveTask.progress}
                          </span>
                        ) : <span />}
                        <button
                          type="button"
                          onClick={() => onSelectTaskId(step.taskId!)}
                          style={{
                            padding: '3px 0',
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--blue, #70a5fd)',
                            fontSize: '9.5px',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          View task in queue ↗
                        </button>
                      </div>
                    )
                  })()}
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

      {/* Step Details & Planned Prompt Inspector Modal */}
      {selectedStepForDetail && (() => {
        const currentStep = plan?.steps.find((s) => s.stepIndex === selectedStepForDetail.stepIndex) ?? selectedStepForDetail
        const roleMeta = getRoleMeta(currentStep.roleId)
        const currentProviderId: WorkerProviderId = (currentStep.providerId as WorkerProviderId) || roleMeta.providerId
        const availableModels = catalog.find((c) => c.providerId === currentProviderId)?.models ?? []
        const isCompleted = currentStep.status === 'completed'
        const isRunning = currentStep.status === 'running'
        const isFailed = currentStep.status === 'failed' || currentStep.status === 'rejected'

        return (
          <div
            role="dialog"
            aria-modal="true"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1000,
              background: 'rgba(5, 10, 15, 0.82)',
              backdropFilter: 'blur(4px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '20px',
            }}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSelectedStepForDetail(null)
                setIsEditingStepPrompt(false)
              }
            }}
          >
            <div style={{
              width: '100%',
              maxWidth: '720px',
              maxHeight: '88vh',
              background: '#12181f',
              border: '1px solid var(--line)',
              borderRadius: '12px',
              boxShadow: '0 16px 40px rgba(0, 0, 0, 0.6)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}>
              {/* Modal Header */}
              <div style={{
                padding: '16px 20px',
                borderBottom: '1px solid var(--line)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: '#151d26',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '6px',
                    background: 'rgba(99, 230, 190, 0.12)',
                    border: '1px solid rgba(99, 230, 190, 0.3)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '12px',
                    fontWeight: 'bold',
                    color: 'var(--accent, #63e6be)',
                  }}>
                    {currentStep.stepIndex}
                  </span>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--muted)', fontWeight: 600 }}>
                        Plan Step {currentStep.stepIndex} of {totalSteps}
                      </span>
                      <span style={{
                        fontSize: '10px',
                        padding: '2px 7px',
                        borderRadius: '999px',
                        fontWeight: 600,
                        background: isCompleted ? 'rgba(99, 230, 190, 0.15)' : isRunning ? 'rgba(112, 165, 253, 0.15)' : isFailed ? 'rgba(255, 107, 107, 0.15)' : 'rgba(255, 255, 255, 0.08)',
                        color: isCompleted ? 'var(--accent, #63e6be)' : isRunning ? 'var(--blue, #70a5fd)' : isFailed ? 'var(--warning, #ff6b6b)' : 'var(--muted)',
                      }}>
                        {isCompleted ? '✓ Completed' : isRunning ? '⚡ Running' : isFailed ? '⚠ Failed / Rejected' : 'Pending'}
                      </span>
                    </div>
                    <h3 style={{ margin: '3px 0 0', fontSize: '15px', color: 'var(--text)' }}>
                      {currentStep.title}
                    </h3>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => { setSelectedStepForDetail(null); setIsEditingStepPrompt(false); }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--muted)',
                    fontSize: '18px',
                    cursor: 'pointer',
                    padding: '4px 8px',
                  }}
                >
                  ✕
                </button>
              </div>

              {/* Modal Scrollable Body */}
              <div style={{ padding: '20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {/* Worker Config Bar */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '12px',
                  padding: '12px',
                  borderRadius: '8px',
                  background: 'var(--field)',
                  border: '1px solid var(--line)',
                }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '10px', color: 'var(--muted)', marginBottom: '4px' }}>Worker Role</label>
                    <select
                      value={currentStep.roleId}
                      onChange={(e) => void handleStepOverride(currentStep.stepIndex, { roleId: e.target.value })}
                      style={{
                        width: '100%',
                        fontSize: '11px',
                        padding: '5px 8px',
                        background: '#0d1318',
                        color: 'var(--text)',
                        border: '1px solid var(--line)',
                        borderRadius: '5px',
                      }}
                    >
                      <option value="scout">⚡ Scout (research)</option>
                      <option value="planner">⚡ Planner (reasoning)</option>
                      <option value="coder">⚡ Coder (implement)</option>
                      <option value="reviewer">⌥ Reviewer (review)</option>
                      <option value="scribe">⌥ Scribe (doc/qa)</option>
                      <option value="engineer">π Engineer (implement)</option>
                      <option value="jev">π Jev (decision engine)</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '10px', color: 'var(--muted)', marginBottom: '4px' }}>CLI Provider</label>
                    <select
                      value={currentProviderId}
                      onChange={(e) => void handleStepOverride(currentStep.stepIndex, { providerId: e.target.value, model: '' })}
                      style={{
                        width: '100%',
                        fontSize: '11px',
                        padding: '5px 8px',
                        background: '#0d1318',
                        color: 'var(--text)',
                        border: '1px solid var(--line)',
                        borderRadius: '5px',
                      }}
                    >
                      <option value="antigravity-cli">⚡ antigravity-cli</option>
                      <option value="codex-cli">⌥ codex-cli</option>
                      <option value="sub-pi">π sub-pi</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '10px', color: 'var(--muted)', marginBottom: '4px' }}>Model</label>
                    <select
                      value={currentStep.model || roleMeta.model || availableModels[0]?.id || ''}
                      onChange={(e) => void handleStepOverride(currentStep.stepIndex, { model: e.target.value })}
                      style={{
                        width: '100%',
                        fontSize: '11px',
                        padding: '5px 8px',
                        background: '#0d1318',
                        color: 'var(--text)',
                        border: '1px solid var(--line)',
                        borderRadius: '5px',
                      }}
                    >
                      {availableModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name || m.id}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Planned Prompt Section */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text)' }}>Planned Prompt & Instructions</span>
                      <span style={{ fontSize: '10px', color: 'var(--muted)' }}>(Exact instructions dispatched to worker)</span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(currentStep.prompt)
                          setCopiedPrompt(true)
                          setTimeout(() => setCopiedPrompt(false), 2000)
                        }}
                        style={{
                          fontSize: '10.5px',
                          padding: '3px 9px',
                          borderRadius: '4px',
                          background: 'rgba(255, 255, 255, 0.06)',
                          border: '1px solid var(--line)',
                          color: 'var(--text)',
                          cursor: 'pointer',
                        }}
                      >
                        {copiedPrompt ? '✓ Copied' : 'Copy Prompt'}
                      </button>
                      {!isEditingStepPrompt ? (
                        <button
                          type="button"
                          onClick={() => {
                            setStepEditPrompt(currentStep.prompt)
                            setIsEditingStepPrompt(true)
                          }}
                          style={{
                            fontSize: '10.5px',
                            padding: '3px 9px',
                            borderRadius: '4px',
                            background: 'rgba(99, 230, 190, 0.1)',
                            border: '1px solid rgba(99, 230, 190, 0.3)',
                            color: 'var(--accent, #63e6be)',
                            cursor: 'pointer',
                          }}
                        >
                          ✎ Edit Prompt
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={async () => {
                            await handleStepOverride(currentStep.stepIndex, { prompt: stepEditPrompt })
                            setIsEditingStepPrompt(false)
                          }}
                          style={{
                            fontSize: '10.5px',
                            padding: '3px 9px',
                            borderRadius: '4px',
                            background: 'var(--accent, #63e6be)',
                            border: 'none',
                            color: '#0a1015',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Save Changes
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditingStepPrompt ? (
                    <textarea
                      value={stepEditPrompt}
                      onChange={(e) => setStepEditPrompt(e.target.value)}
                      rows={10}
                      style={{
                        width: '100%',
                        padding: '12px',
                        background: '#0a0e13',
                        border: '1px solid var(--accent, #63e6be)',
                        borderRadius: '6px',
                        color: 'var(--text)',
                        fontSize: '12px',
                        fontFamily: 'monospace',
                        lineHeight: '1.5',
                        resize: 'vertical',
                      }}
                    />
                  ) : (
                    <pre style={{
                      margin: 0,
                      padding: '14px',
                      background: '#0a0e13',
                      border: '1px solid var(--line)',
                      borderRadius: '6px',
                      color: '#e1e7ec',
                      fontSize: '12px',
                      fontFamily: 'monospace',
                      lineHeight: '1.55',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: '260px',
                      overflowY: 'auto',
                    }}>
                      {currentStep.prompt || '(No prompt defined for this step)'}
                    </pre>
                  )}
                </div>

                {/* Pi Evaluation Card (if present) */}
                {currentStep.evaluation && (
                  <div style={{
                    padding: '14px',
                    borderRadius: '8px',
                    background: currentStep.evaluation.verdict === 'approve' ? 'rgba(99, 230, 190, 0.08)' : 'rgba(255, 107, 107, 0.08)',
                    border: `1px solid ${currentStep.evaluation.verdict === 'approve' ? 'rgba(99, 230, 190, 0.25)' : 'rgba(255, 107, 107, 0.25)'}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '11px', fontWeight: 'bold', textTransform: 'uppercase', color: currentStep.evaluation.verdict === 'approve' ? 'var(--accent, #63e6be)' : 'var(--warning, #ff6b6b)' }}>
                        Pi Autonomous Review Verdict: {currentStep.evaluation.verdict.toUpperCase()}
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: '12px', color: 'var(--text)', lineHeight: '1.45' }}>
                      {currentStep.evaluation.notes || 'No review notes provided.'}
                    </p>
                  </div>
                )}

                {/* Linked Task & Timing Details */}
                {currentStep.taskId && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 14px',
                    borderRadius: '6px',
                    background: 'var(--field)',
                    border: '1px solid var(--line)',
                    fontSize: '11px',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ color: 'var(--muted)' }}>Worker Task ID:</span>
                      <code>{currentStep.taskId}</code>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStepForDetail(null)
                        onSelectTaskId(currentStep.taskId!)
                      }}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--blue, #70a5fd)',
                        fontSize: '11px',
                        cursor: 'pointer',
                        fontWeight: 600,
                      }}
                    >
                      Inspect Task Execution Log ↗
                    </button>
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div style={{
                padding: '12px 20px',
                borderTop: '1px solid var(--line)',
                background: '#151d26',
                display: 'flex',
                justifyContent: 'flex-end',
              }}>
                <button
                  type="button"
                  onClick={() => { setSelectedStepForDetail(null); setIsEditingStepPrompt(false); }}
                  style={{
                    padding: '6px 16px',
                    fontSize: '12px',
                    borderRadius: '6px',
                    background: 'var(--field)',
                    border: '1px solid var(--line)',
                    color: 'var(--text)',
                    cursor: 'pointer',
                  }}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Full Plan Overview Modal */}
      {showFullOverview && plan && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(5, 10, 15, 0.82)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowFullOverview(false)
          }}
        >
          <div style={{
            width: '100%',
            maxWidth: '780px',
            maxHeight: '90vh',
            background: '#12181f',
            border: '1px solid var(--line)',
            borderRadius: '12px',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.6)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}>
            {/* Header */}
            <div style={{
              padding: '16px 20px',
              borderBottom: '1px solid var(--line)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              background: '#151d26',
            }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--muted)', fontWeight: 600 }}>
                    Full Plan Overview & Task Prompts
                  </span>
                  <span style={{ fontSize: '11px', color: 'var(--accent, #63e6be)', fontWeight: 600 }}>
                    {completedSteps} of {totalSteps} completed ({progressPercent}%)
                  </span>
                </div>
                <h2 style={{ margin: '3px 0 0', fontSize: '16px', color: 'var(--text)' }}>
                  {plan.title}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setShowFullOverview(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--muted)',
                  fontSize: '18px',
                  cursor: 'pointer',
                  padding: '4px 8px',
                }}
              >
                ✕
              </button>
            </div>

            {/* Steps List */}
            <div style={{ padding: '20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {plan.steps.map((step) => {
                const roleMeta = getRoleMeta(step.roleId)
                const isCompleted = step.status === 'completed'
                const isRunning = step.status === 'running'
                const isFailed = step.status === 'failed' || step.status === 'rejected'

                return (
                  <div
                    key={step.stepIndex}
                    style={{
                      borderRadius: '8px',
                      border: `1px solid ${isCompleted ? 'rgba(99, 230, 190, 0.3)' : isRunning ? 'var(--accent, #63e6be)' : 'var(--line)'}`,
                      background: isRunning ? 'rgba(99, 230, 190, 0.05)' : 'var(--field)',
                      padding: '14px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{
                          width: '24px',
                          height: '24px',
                          borderRadius: '50%',
                          background: isCompleted ? 'var(--accent, #63e6be)' : 'rgba(255, 255, 255, 0.1)',
                          color: isCompleted ? '#0a1015' : 'var(--text)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '11px',
                          fontWeight: 'bold',
                        }}>
                          {isCompleted ? '✓' : step.stepIndex}
                        </span>
                        <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text)' }}>
                          {step.title}
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span style={{
                          fontSize: '10px',
                          padding: '2px 7px',
                          borderRadius: '4px',
                          background: 'rgba(255, 255, 255, 0.06)',
                          color: 'var(--text)',
                          fontWeight: 600,
                        }}>
                          {roleMeta.icon} {roleMeta.name}
                        </span>
                        <span style={{
                          fontSize: '10px',
                          padding: '2px 7px',
                          borderRadius: '4px',
                          background: isCompleted ? 'rgba(99, 230, 190, 0.15)' : isRunning ? 'rgba(112, 165, 253, 0.15)' : isFailed ? 'rgba(255, 107, 107, 0.15)' : 'rgba(255, 255, 255, 0.06)',
                          color: isCompleted ? 'var(--accent, #63e6be)' : isRunning ? 'var(--blue, #70a5fd)' : isFailed ? 'var(--warning, #ff6b6b)' : 'var(--muted)',
                          fontWeight: 600,
                        }}>
                          {isCompleted ? 'Done' : isRunning ? 'Running' : isFailed ? 'Issue' : 'Pending'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setShowFullOverview(false)
                            setSelectedStepForDetail(step)
                          }}
                          style={{
                            fontSize: '10px',
                            padding: '2px 8px',
                            borderRadius: '4px',
                            background: 'transparent',
                            border: '1px solid var(--line)',
                            color: 'var(--blue, #70a5fd)',
                            cursor: 'pointer',
                          }}
                        >
                          Details & Edit ↗
                        </button>
                      </div>
                    </div>

                    {/* Prompt Box */}
                    <div style={{
                      background: '#0d1318',
                      border: '1px solid rgba(255, 255, 255, 0.05)',
                      borderRadius: '6px',
                      padding: '10px 12px',
                      fontSize: '11.5px',
                      color: '#d0d7de',
                      fontFamily: 'monospace',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: '120px',
                      overflowY: 'auto',
                      lineHeight: '1.45',
                    }}>
                      {step.prompt || '(No prompt specified)'}
                    </div>

                    {step.evaluation && (
                      <div style={{
                        fontSize: '10.5px',
                        color: step.evaluation.verdict === 'approve' ? 'var(--accent, #63e6be)' : 'var(--warning, #ff6b6b)',
                      }}>
                        Pi Evaluation: <strong>{step.evaluation.verdict}</strong> — {step.evaluation.notes}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* Footer */}
            <div style={{
              padding: '12px 20px',
              borderTop: '1px solid var(--line)',
              background: '#151d26',
              display: 'flex',
              justifyContent: 'flex-end',
            }}>
              <button
                type="button"
                onClick={() => setShowFullOverview(false)}
                style={{
                  padding: '6px 16px',
                  fontSize: '12px',
                  borderRadius: '6px',
                  background: 'var(--field)',
                  border: '1px solid var(--line)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
