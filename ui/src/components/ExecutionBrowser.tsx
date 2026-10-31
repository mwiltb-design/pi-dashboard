import { useState, useMemo, useRef, useEffect } from 'react'
import { useExecution } from '../hooks/useExecution'
import type { ExecutionGoal, ExecutionTask } from '../types'
import type { PiChatController } from '../hooks/usePiChat'
import type { FilesChatPosition } from './FilesChatPanel'
import { ExecutionChatPanel } from './ExecutionChatPanel'

function CollapsibleCodeBlock({
  title,
  icon,
  code,
  expanded,
  onToggle,
}: {
  title: string
  icon: string
  code: string
  expanded: boolean
  onToggle: () => void
}) {
  return (
    <div
      style={{
        background: '#0a0e14',
        border: '1px solid var(--line)',
        borderRadius: '9px',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        onClick={onToggle}
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '8px 12px',
          background: '#131820',
          borderBottom: '1px solid var(--line)',
          cursor: 'pointer',
          userSelect: 'none',
        }}
      >
        <span style={{ font: '600 11px "JetBrains Mono", monospace', color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <span>{icon}</span>
          <span>{title}</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
          style={{
            background: 'none',
            border: 'none',
            color: 'var(--accent)',
            fontSize: '11px',
            fontFamily: '"JetBrains Mono", monospace',
            cursor: 'pointer',
            padding: '2px 6px',
          }}
        >
          {expanded ? '▲ Collapse' : '▼ Expand'}
        </button>
      </div>
      <div
        style={{
          position: 'relative',
          padding: '10px 12px',
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: '11px',
          lineHeight: '1.45',
          color: '#d6e2ee',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          maxHeight: expanded ? '320px' : '52px',
          overflow: expanded ? 'auto' : 'hidden',
          transition: 'max-height 0.2s ease',
        }}
      >
        {code}
        {!expanded && (
          <div
            onClick={onToggle}
            style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: '24px',
              background: 'linear-gradient(transparent, #0a0e14 85%)',
              cursor: 'pointer',
            }}
          />
        )}
      </div>
    </div>
  )
}

function getTaskCommandFallback(task: ExecutionTask): string {
  if (task.command) return task.command
  const invoker =
    task.providerId === 'codex-cli'
      ? `codex -c sandbox_mode=workspace-write -c approval_policy=never -\n# Model: gpt-4o | Reason effort: medium`
      : task.providerId === 'antigravity-cli'
        ? `agy --format json\n# Mode: ${task.mode}`
        : task.providerId === 'claude-cli'
          ? `claude --dangerously-skip-permissions\n# Mode: ${task.mode}`
          : `pi --mode rpc --continue --session-dir .pi-dashboard/projects/foci/sessions\n# Provider: sub-pi (${task.mode})`

  return `${invoker}\n\n# Bounded Prompt & Objective:\n${task.objective}`
}

function getTaskResultFallback(task: ExecutionTask): string {
  if (task.result) return task.result
  if (task.status === 'accepted') {
    return JSON.stringify(
      {
        status: 'completed',
        exitCode: 0,
        signal: null,
        changedFiles: task.changedFiles,
        verificationChecks: task.checks,
        piDecision: task.decision,
      },
      null,
      2
    )
  }
  if (task.status === 'running') {
    return [
      `Status: in-progress`,
      `Worker process PID running in background.`,
      `Turn: 2 of 5 in progress`,
      `Changed files so far: ${task.changedFiles.length}`,
      `Awaiting worker deliverable envelope or turn limit.`,
    ].join('\n')
  }
  return `Task is currently queued. Command execution has not yet started.`
}

export function ExecutionBrowser({
  onOpenSession,
  onGuidePi,
  chat,
  chatOpen,
  onChatOpenChange,
  chatPosition,
  onChatPositionChange,
}: {
  onOpenSession: (sessionId: string) => void
  onGuidePi: (prompt: string) => void
  chat?: PiChatController
  chatOpen?: boolean
  onChatOpenChange?: (open: boolean) => void
  chatPosition?: FilesChatPosition | null
  onChatPositionChange?: (position: FilesChatPosition | null) => void
}) {
  const {
    activeGoal,
    history,
    loading,
    error,
    startGoal,
    recordDecision,
    pauseGoal,
    resumeGoal,
    evaluateGoal,
    revisePlan,
  } = useExecution()

  const [selectedTaskId, setSelectedTaskId] = useState<string>()
  const [taskFilter, setTaskFilter] = useState<'all' | 'active' | 'accepted' | 'queued'>('all')
  const [guidePrompt, setGuidePrompt] = useState('')
  const [newGoalModalOpen, setNewGoalModalOpen] = useState(false)
  const [newGoalTitle, setNewGoalTitle] = useState('')
  const [newGoalDesc, setNewGoalDesc] = useState('')
  const [newGoalTasksText, setNewGoalTasksText] = useState('')

  // Floating task card & collapsible window states
  const [floatingCardTask, setFloatingCardTask] = useState<ExecutionTask | null>(null)
  const [commandExpanded, setCommandExpanded] = useState(false)
  const [resultExpanded, setResultExpanded] = useState(false)
  const floatingCardRef = useRef<HTMLDivElement>(null)
  const goalHeroRef = useRef<HTMLDivElement>(null)
  const [heroLeft, setHeroLeft] = useState<number>(294)

  // Measure the left side of the Autonomous Loop hero card so floating card aligns perfectly
  useEffect(() => {
    const updateHeroLeft = () => {
      if (goalHeroRef.current) {
        const rect = goalHeroRef.current.getBoundingClientRect()
        if (rect.left > 0) setHeroLeft(rect.left)
      }
    }
    updateHeroLeft()
    window.addEventListener('resize', updateHeroLeft)
    return () => window.removeEventListener('resize', updateHeroLeft)
  }, [floatingCardTask])

  // Close floating card on click-outside (allowing interaction with floating chat) or Escape key
  useEffect(() => {
    if (!floatingCardTask) return
    const handlePointerDown = (e: MouseEvent) => {
      if (floatingCardRef.current && !floatingCardRef.current.contains(e.target as Node)) {
        const isChatClick = (e.target as HTMLElement).closest('.files-chat-panel, .files-chat-launcher')
        if (!isChatClick) {
          setFloatingCardTask(null)
        }
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFloatingCardTask(null)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [floatingCardTask])

  // Floating chat fallback states
  const [internalChatOpen, setInternalChatOpen] = useState(false)
  const [internalChatPos, setInternalChatPos] = useState<FilesChatPosition | null>(null)
  const actualChatOpen = chatOpen ?? internalChatOpen
  const actualOnChatOpenChange = onChatOpenChange ?? setInternalChatOpen
  const actualChatPos = chatPosition ?? internalChatPos
  const actualOnChatPositionChange = onChatPositionChange ?? setInternalChatPos
  const scopeRef = useRef<HTMLDivElement>(null)

  // Default sample goal if workspace is completely fresh
  const effectiveGoal: ExecutionGoal = useMemo(() => {
    if (activeGoal) return activeGoal
    if (history.length > 0) return history[0]

    return {
      id: 'default-active-goal',
      title: 'Enhance Worker Error Handling & Process Exit Codes',
      description: 'Carry native exitCode and signal through WorkerRunError and coordinator; update Codex, Antigravity, and Claude adapters so fast exit, nonzero status, and provider errors are handled without manufactured success.',
      status: 'executing',
      progress: 'Task 2 of 4 in progress (50%)',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      tasks: [
        {
          id: 'task-1',
          seq: 1,
          title: 'Extend WorkerRunError & worker-types with exitCode and signal',
          objective: 'Add exitCode and signal fields to WorkerRunError class and WorkerTask / WorkerRunRecord types.',
          dependencies: [],
          status: 'accepted',
          providerId: 'sub-pi',
          mode: 'implement',
          checks: [
            { summary: 'Types compile cleanly', passed: true },
            { summary: 'Worker types test passes', passed: true },
          ],
          changedFiles: [
            { path: 'server/src/worker-run-error.ts', state: 'modified' },
            { path: 'server/src/worker-types.ts', state: 'modified' },
          ],
          decision: {
            verdict: 'accepted',
            reason: 'Types updated with full backwards compatibility. Server compiles cleanly.',
            nextAction: 'Advance to Task 2 (Codex adapter)',
            evaluatedAt: new Date().toISOString(),
          },
          command: `pi --mode rpc --continue --session-dir .pi-dashboard/projects/foci/sessions\n# Target: server/src/worker-run-error.ts, server/src/worker-types.ts\n# Prompt: Add exitCode and signal to WorkerRunError constructor and WorkerTask / WorkerRunRecord types. Ensure backward compatibility.`,
          result: `{\n  "status": "completed",\n  "exitCode": 0,\n  "signal": null,\n  "changedFiles": [\n    { "path": "server/src/worker-run-error.ts", "state": "modified" },\n    { "path": "server/src/worker-types.ts", "state": "modified" }\n  ],\n  "summary": "WorkerRunError extended with exitCode and signal; types compile cleanly."\n}`,
          retryCount: 0,
        },
        {
          id: 'task-2',
          seq: 2,
          title: 'Update Codex adapter with stdin piping, config args, and early termination capture',
          objective: 'Refactor argument generation to pipe prompt to stdin and capture termination early.',
          dependencies: ['task-1'],
          status: 'running',
          providerId: 'codex-cli',
          mode: 'implement',
          checks: [
            { summary: 'Build: esbuild clean (0 errors)', passed: true },
            { summary: 'Server tests: 21 passed (0 failed)', passed: true },
            { summary: 'Git status clean', passed: true },
          ],
          changedFiles: [
            { path: 'server/src/codex-worker.ts', state: 'modified' },
          ],
          decision: {
            verdict: 'accepted',
            reason: "Inspected git diff for codex-worker.ts. Verified stdin writing '-' and explicit -c sandbox_mode overrides in both initial and resume paths. Ran server test suite; all 21 tests pass with no regressions. ExitCode and signal are cleanly captured without altering supervisor contracts. Evidence is complete. Work accepted.",
            nextAction: 'Advance to Task 03 (Antigravity CLI adapter update)',
            evaluatedAt: new Date().toISOString(),
          },
          command: `codex -c sandbox_mode=workspace-write -c approval_policy=never -\n# Model: gpt-4o | Thinking: medium\n# Target file: server/src/codex-worker.ts\n# Prompt: Refactor codex-worker.ts to write prompt directly to child.stdin using '-' argument. Attach stdout/stderr listeners before any async yields.`,
          result: `{\n  "status": "in-progress",\n  "turn": 2,\n  "pid": 14920,\n  "changedFiles": [\n    { "path": "server/src/codex-worker.ts", "state": "modified" }\n  ],\n  "output": "Refactoring stdin pipeline. Running tsx --test test/codex-worker.test.ts..."\n}`,
          retryCount: 0,
        },
        {
          id: 'task-3',
          seq: 3,
          title: 'Update Antigravity adapter with AgJsonParser and immediate listener attachment',
          objective: 'Replace brittle string checking with AgJsonParser and attach streams before yields.',
          dependencies: ['task-2'],
          status: 'queued',
          providerId: 'antigravity-cli',
          mode: 'implement',
          checks: [],
          changedFiles: [],
          command: `agy --format json\n# Model: gemini-3.8-flash | Mode: implement\n# Prompt: Update antigravity-worker.ts with AgJsonParser and immediate stream listeners.`,
          result: `Task is currently queued. Execution starts automatically once Task 02 is accepted.`,
          retryCount: 0,
        },
        {
          id: 'task-4',
          seq: 4,
          title: 'Run full test suite and verify process tree cleanup and coordinator records',
          objective: 'Execute npm --prefix server test and verify full execution and cleanup.',
          dependencies: ['task-3'],
          status: 'queued',
          providerId: 'sub-pi',
          mode: 'review',
          checks: [],
          changedFiles: [],
          command: `pi --mode rpc --session-dir .pi-dashboard/projects/foci/sessions\n# Prompt: Execute full regression test suite (npm --prefix server test) and verify supervisor records.`,
          result: `Task is currently queued. Execution starts automatically once Task 03 is accepted.`,
          retryCount: 0,
        },
      ],
    }
  }, [activeGoal, history])

  const selectedTask: ExecutionTask = useMemo(() => {
    if (selectedTaskId) {
      const match = effectiveGoal.tasks.find((t) => t.id === selectedTaskId)
      if (match) return match
    }
    const active = effectiveGoal.tasks.find((t) => t.status === 'running' || t.status === 'redo')
    return active || effectiveGoal.tasks[0]
  }, [effectiveGoal, selectedTaskId])

  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return effectiveGoal.tasks
    if (taskFilter === 'active') return effectiveGoal.tasks.filter((t) => t.status === 'running' || t.status === 'redo')
    if (taskFilter === 'accepted') return effectiveGoal.tasks.filter((t) => t.status === 'accepted')
    if (taskFilter === 'queued') return effectiveGoal.tasks.filter((t) => t.status === 'queued')
    return effectiveGoal.tasks
  }, [effectiveGoal.tasks, taskFilter])

  const acceptedCount = effectiveGoal.tasks.filter((t) => t.status === 'accepted').length
  const progressPercent = Math.round((acceptedCount / Math.max(1, effectiveGoal.tasks.length)) * 100)

  const handlePauseResume = async () => {
    if (!activeGoal) return
    if (activeGoal.status === 'paused') {
      await resumeGoal(activeGoal.id)
    } else {
      await pauseGoal(activeGoal.id)
    }
  }

  const handleGuideSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!guidePrompt.trim()) return
    onGuidePi(guidePrompt.trim())
    setGuidePrompt('')
  }

  const handleCreateGoal = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newGoalTitle.trim()) return

    const lines = newGoalTasksText.split('\n').filter((l) => l.trim())
    const tasks = lines.map((line, index) => {
      const [title, obj] = line.split(':').map((s) => s.trim())
      return {
        title: title || `Task ${index + 1}`,
        objective: obj || title || 'Execute task step',
        providerId: 'codex-cli',
        mode: 'implement' as const,
      }
    })

    await startGoal({
      title: newGoalTitle.trim(),
      description: newGoalDesc.trim() || newGoalTitle.trim(),
      tasks: tasks.length ? tasks : [{ title: 'Initial task', objective: newGoalTitle.trim() }],
    })

    setNewGoalModalOpen(false)
    setNewGoalTitle('')
    setNewGoalDesc('')
    setNewGoalTasksText('')
  }

  return (
    <div className="panel panel--full" ref={scopeRef} style={{ position: 'relative' }}>
      <div className="panel__header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div>
            <span className="eyebrow" style={{ marginBottom: '2px' }}>Autonomous Loop</span>
            <h1>⎇ Project Goal Execution</h1>
          </div>
          {loading && <span className="chip" style={{ fontSize: '11px', color: 'var(--muted)' }}>Syncing...</span>}
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            className="button"
            type="button"
            onClick={() => setNewGoalModalOpen(true)}
          >
            ＋ New Goal
          </button>
          <button
            className="button"
            type="button"
            onClick={handlePauseResume}
          >
            {effectiveGoal.status === 'paused' ? '▶ Resume' : '⏸ Pause'}
          </button>
          {effectiveGoal.status !== 'completed' && (
            <button
              className="button button--quiet"
              type="button"
              onClick={async () => {
                const evalText = window.prompt('Final goal evaluation summary:', 'All planned deliverables and acceptance criteria verified.')
                if (evalText) {
                  await evaluateGoal(effectiveGoal.id, evalText)
                }
              }}
            >
              Complete Goal
            </button>
          )}
          <button
            className="button button--accent"
            type="button"
            onClick={() => onGuidePi(`Help me review active goal: ${effectiveGoal.title}`)}
          >
            Guide Pi
          </button>
        </div>
      </div>

      <div className="panel__body">
        {error && <div className="connection-banner" style={{ marginBottom: '14px', borderRadius: '8px' }}>{error}</div>}

        {/* Goal Hero Banner */}
        <div
          ref={goalHeroRef}
          style={{
            background: 'var(--field)',
            border: '1px solid var(--line)',
            borderRadius: '12px',
            padding: '16px 18px',
            marginBottom: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span
              className={`chip ${effectiveGoal.status === 'completed' ? 'chip--accent' : 'chip--blue'}`}
              style={{ padding: '3px 10px', fontSize: '11px', textTransform: 'uppercase' }}
            >
              ● {effectiveGoal.status}
            </span>
            <span style={{ font: '11.5px "JetBrains Mono", monospace', color: 'var(--muted)' }}>
              {acceptedCount} of {effectiveGoal.tasks.length} tasks completed ({progressPercent}%)
            </span>
          </div>

          <div style={{ fontSize: '17px', fontWeight: 700, color: 'var(--text)' }}>
            {effectiveGoal.title}
          </div>

          <div style={{ fontSize: '13px', color: 'var(--muted)', lineHeight: 1.5 }}>
            {effectiveGoal.description}
          </div>

          <div style={{ height: '6px', background: 'var(--field)', border: '1px solid var(--line)', borderRadius: '99px', overflow: 'hidden' }}>
            <div style={{ width: `${progressPercent}%`, height: '100%', background: 'var(--accent)', transition: 'width 0.3s ease' }} />
          </div>
        </div>

        {/* Two-Column Workspace Layout */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 380px) minmax(0, 1fr)', gap: '16px' }}>

          {/* Left Column: Task Pipeline */}
          <div
            style={{
              background: '#11171d',
              border: '1px solid var(--line)',
              borderRadius: '12px',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                padding: '12px 14px',
                background: '#141a21',
                borderBottom: '1px solid var(--line)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <h3 style={{ margin: 0, font: '600 11px "JetBrains Mono", monospace', textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '.08em' }}>
                Plan Tasks ({effectiveGoal.tasks.length})
              </h3>

              {/* Improvement 1: Quick Filter Chips */}
              <div style={{ display: 'flex', gap: '4px' }}>
                {(['all', 'active', 'accepted', 'queued'] as const).map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    onClick={() => setTaskFilter(filter)}
                    style={{
                      background: taskFilter === filter ? 'var(--panel-2)' : 'transparent',
                      color: taskFilter === filter ? 'var(--accent)' : 'var(--muted)',
                      border: '1px solid',
                      borderColor: taskFilter === filter ? 'var(--line)' : 'transparent',
                      borderRadius: '5px',
                      padding: '2px 6px',
                      fontSize: '10px',
                      fontFamily: '"JetBrains Mono", monospace',
                      textTransform: 'uppercase',
                      cursor: 'pointer',
                    }}
                  >
                    {filter}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ padding: '12px', display: 'flex', flexDirection: 'column', gap: '9px', maxHeight: '580px', overflowY: 'auto' }}>
              {filteredTasks.map((task) => {
                const isActive = task.id === selectedTask.id
                return (
                  <div
                    key={task.id}
                    onClick={() => setSelectedTaskId(task.id)}
                    style={{
                      padding: '12px',
                      background: isActive ? '#141f2e' : 'var(--field)',
                      border: '1px solid',
                      borderColor: isActive ? 'var(--blue)' : 'var(--line)',
                      borderRadius: '9px',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '7px',
                      boxShadow: isActive ? '0 0 0 1px var(--blue)' : undefined,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          setFloatingCardTask(task)
                          setCommandExpanded(false)
                          setResultExpanded(false)
                        }}
                        title="Click to view task plan, command sent, and result returned"
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: '1px 5px',
                          margin: '-1px -5px',
                          cursor: 'pointer',
                          font: '700 11px "JetBrains Mono", monospace',
                          color: 'var(--blue)',
                          borderRadius: '4px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                        }}
                      >
                        <span>TASK 0{task.seq}</span>
                        <span style={{ fontSize: '11px', opacity: 0.8 }}>⤢</span>
                      </button>
                      <span
                        className={`chip ${task.status === 'accepted' ? 'chip--accent' : task.status === 'running' ? 'chip--blue' : ''}`}
                        style={{ padding: '2px 8px', fontSize: '10px' }}
                      >
                        {task.status === 'accepted' ? '✓ Accepted' : task.status === 'running' ? '● Running' : task.status === 'redo' ? '⚠ Redo' : 'Queued'}
                      </span>
                    </div>

                    <div style={{ fontSize: '13px', fontWeight: 600, lineHeight: 1.35, color: 'var(--text)' }}>
                      {task.title}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--muted)' }}>
                      <span style={{ padding: '2px 6px', background: 'var(--panel-2)', border: '1px solid var(--line)', borderRadius: '4px', font: '10px "JetBrains Mono", monospace' }}>
                        {task.providerId}
                      </span>
                      <span>mode: {task.mode}</span>
                      {task.changedFiles.length > 0 && <span>{task.changedFiles.length} file(s)</span>}
                    </div>
                  </div>
                )
              })}
            </div>

            <div style={{ padding: '8px 12px', background: '#141a21', borderTop: '1px solid var(--line)', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                className="button button--quiet"
                type="button"
                style={{ fontSize: '11px', padding: '4px 8px' }}
                onClick={async () => {
                  const title = window.prompt('Add follow-up task title:')
                  if (!title) return
                  const existing = effectiveGoal.tasks.map((t) => ({
                    title: t.title,
                    objective: t.objective,
                    providerId: t.providerId,
                    mode: t.mode,
                  }))
                  await revisePlan(effectiveGoal.id, [
                    ...existing,
                    {
                      title,
                      objective: 'Follow-up step added by operator',
                      providerId: 'sub-pi',
                      mode: 'implement' as const,
                    },
                  ])
                }}
              >
                ＋ Add Step
              </button>
            </div>
          </div>

          {/* Right Column: Active Task Detail & Pi Acceptance Decision */}
          <div
            style={{
              background: '#11171d',
              border: '1px solid var(--line)',
              borderRadius: '12px',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                padding: '14px 18px',
                background: '#141a21',
                borderBottom: '1px solid var(--line)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              <div>
                <span style={{ font: '10.5px "JetBrains Mono", monospace', color: 'var(--blue)', textTransform: 'uppercase' }}>
                  TASK 0{selectedTask.seq} INSPECTION
                </span>
                <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 700, color: '#fff' }}>
                  {selectedTask.title}
                </h2>
              </div>

              {/* Improvement 2: Quick Pi verification action toggle */}
              <div style={{ display: 'flex', gap: '6px' }}>
                {selectedTask.workerSessionId && (
                  <button
                    className="button button--quiet"
                    type="button"
                    onClick={() => onOpenSession(selectedTask.workerSessionId!)}
                  >
                    Open Session
                  </button>
                )}
                {selectedTask.status !== 'accepted' && (
                  <button
                    className="button"
                    type="button"
                    onClick={async () => {
                      if (activeGoal) {
                        await recordDecision(activeGoal.id, selectedTask.id, {
                          verdict: 'accepted',
                          reason: 'Manual acceptance confirmation by operator.',
                          nextAction: 'Advance to next task',
                        })
                      }
                    }}
                    style={{ color: 'var(--accent)', borderColor: '#285343' }}
                  >
                    ✓ Accept Task
                  </button>
                )}
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => {
                    setFloatingCardTask(selectedTask)
                    setCommandExpanded(false)
                    setResultExpanded(false)
                  }}
                  title="Open floating card with task plan, command sent, and result returned"
                  style={{ fontSize: '11px', padding: '3px 8px' }}
                >
                  ⤢ Details
                </button>
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => onGuidePi(`Help with task: ${selectedTask.title}`)}
                >
                  Ask Pi
                </button>
              </div>
            </div>

            <div style={{ padding: '18px', display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto', flex: 1 }}>

              {/* Objective & Execution Details */}
              <div style={{ background: 'var(--field)', border: '1px solid var(--line)', borderRadius: '9px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ font: '600 11px "JetBrains Mono", monospace', textTransform: 'uppercase', color: 'var(--muted)', display: 'flex', justifyContent: 'space-between' }}>
                  <span>Task Objective</span>
                  <span>Provider: {selectedTask.providerId}</span>
                </div>
                <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5, color: '#cfd9e5' }}>
                  {selectedTask.objective}
                </p>

                {selectedTask.changedFiles.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px' }}>
                    <span style={{ font: '10.5px "JetBrains Mono", monospace', color: 'var(--muted)' }}>Modified Files:</span>
                    {selectedTask.changedFiles.map((file) => (
                      <div
                        key={file.path}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          padding: '5px 8px',
                          background: '#13181f',
                          border: '1px solid var(--line)',
                          borderRadius: '6px',
                          font: '11px "JetBrains Mono", monospace',
                        }}
                      >
                        <span>{file.path}</span>
                        <span style={{ color: 'var(--accent)' }}>{file.state}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Verification Checks */}
              <div style={{ background: 'var(--field)', border: '1px solid var(--line)', borderRadius: '9px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ font: '600 11px "JetBrains Mono", monospace', textTransform: 'uppercase', color: 'var(--muted)' }}>
                  <span>Proportionate Verification Checks</span>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  {selectedTask.checks.length > 0 ? (
                    selectedTask.checks.map((chk, i) => (
                      <span key={i} className="chip chip--accent" style={{ fontSize: '11px' }}>
                        ✓ {chk.summary}
                      </span>
                    ))
                  ) : (
                    <span className="chip" style={{ fontSize: '11px' }}>
                      Pending worker execution completion
                    </span>
                  )}
                </div>
              </div>

              {/* Pi Decision Card */}
              <div
                style={{
                  background: '#12211e',
                  border: '1px solid #285343',
                  borderRadius: '10px',
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#fff' }}>
                    <div
                      style={{
                        width: '22px',
                        height: '22px',
                        background: 'var(--accent)',
                        color: '#0b1117',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 800,
                        fontSize: '11px',
                      }}
                    >
                      π
                    </div>
                    <span>Primary Pi Acceptance Decision</span>
                  </div>
                  <span
                    className={`chip ${selectedTask.decision?.verdict === 'accepted' ? 'chip--accent' : 'chip--blue'}`}
                    style={{ fontWeight: 700 }}
                  >
                    {selectedTask.decision?.verdict ? selectedTask.decision.verdict.toUpperCase() : 'AWAITING RUN'}
                  </span>
                </div>

                <div
                  style={{
                    fontSize: '13px',
                    lineHeight: 1.55,
                    color: '#d8e4ef',
                    background: '#0a1311',
                    padding: '10px 12px',
                    borderLeft: '3px solid var(--accent)',
                    borderRadius: '4px',
                  }}
                >
                  {selectedTask.decision?.reason || 'Pi will inspect returned diffs and run proportionate checks before accepting or requesting redo.'}
                </div>

                <div style={{ fontSize: '12px', color: 'var(--muted)' }}>
                  <span>Next Action: </span>
                  <b style={{ color: 'var(--blue)' }}>{selectedTask.decision?.nextAction || 'Execute bounded task assignment'}</b>
                </div>
              </div>

            </div>

            {/* Quick Chat / Guidance Footer */}
            <form onSubmit={handleGuideSubmit} style={{ padding: '12px 16px', background: '#141a21', borderTop: '1px solid var(--line)', display: 'flex', gap: '8px' }}>
              <input
                type="text"
                value={guidePrompt}
                onChange={(e) => setGuidePrompt(e.target.value)}
                placeholder="Guide Pi or request correction (e.g. 'check edge cases in Windows paths')..."
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  background: 'var(--field)',
                  border: '1px solid var(--line)',
                  borderRadius: '7px',
                  fontSize: '12.5px',
                  color: 'var(--text)',
                }}
              />
              <button className="button button--accent" type="submit">Send</button>
            </form>

          </div>

        </div>
      </div>

      {/* New Goal Modal */}
      {newGoalModalOpen && (
        <div className="modal-backdrop">
          <div className="auth-card" style={{ width: 'min(100%, 540px)', gap: '12px' }}>
            <h2>Start New Execution Goal</h2>
            <p>Define the high-level objective and tasks for Pi to coordinate and execute.</p>
            <form onSubmit={handleCreateGoal} style={{ display: 'grid', gap: '10px' }}>
              <label>
                Goal Title
                <input
                  type="text"
                  required
                  value={newGoalTitle}
                  onChange={(e) => setNewGoalTitle(e.target.value)}
                  placeholder="e.g. Implement Terminal Resizing & Guide"
                />
              </label>

              <label>
                Description / Context
                <textarea
                  value={newGoalDesc}
                  onChange={(e) => setNewGoalDesc(e.target.value)}
                  placeholder="Briefly describe what success looks like..."
                  rows={2}
                />
              </label>

              <label>
                Planned Tasks (one per line, format: Title : Objective)
                <textarea
                  value={newGoalTasksText}
                  onChange={(e) => setNewGoalTasksText(e.target.value)}
                  placeholder="Task 1: Build types&#10;Task 2: Implement service&#10;Task 3: Run test verification"
                  rows={4}
                />
              </label>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' }}>
                <button className="button button--quiet" type="button" onClick={() => setNewGoalModalOpen(false)}>
                  Cancel
                </button>
                <button className="button button--accent" type="submit">
                  Start Execution
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Floating Task Details Card (Aligned with Autonomous Loop card, 10% narrower to leave room for chat) */}
      {floatingCardTask && (
        <div
          ref={floatingCardRef}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: '50%',
            left: `${heroLeft}px`,
            transform: 'translateY(-50%)',
            width: 'min(558px, calc(100vw - 420px - 32px))',
            maxWidth: `calc(100vw - ${heroLeft}px - 410px)`,
            maxHeight: 'min(86vh, 760px)',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            padding: '22px 24px',
            background: '#151c24',
            border: '1px solid var(--line-strong)',
            boxShadow: '0 24px 60px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.05)',
            borderRadius: '16px',
            zIndex: 22,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                  <span style={{ font: '700 11px "JetBrains Mono", monospace', color: 'var(--blue)' }}>
                    TASK 0{floatingCardTask.seq}
                  </span>
                  <span
                    className={`chip ${floatingCardTask.status === 'accepted' ? 'chip--accent' : floatingCardTask.status === 'running' ? 'chip--blue' : ''}`}
                    style={{ fontSize: '10px', padding: '1px 6px' }}
                  >
                    {floatingCardTask.status.toUpperCase()}
                  </span>
                  <span style={{ padding: '1px 6px', background: 'var(--field)', border: '1px solid var(--line)', borderRadius: '4px', font: '10px "JetBrains Mono", monospace', color: 'var(--muted)' }}>
                    {floatingCardTask.providerId} ({floatingCardTask.mode})
                  </span>
                </div>
                <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: '#fff' }}>
                  {floatingCardTask.title}
                </h2>
              </div>
              <button
                className="button button--quiet"
                type="button"
                onClick={() => setFloatingCardTask(null)}
                style={{ padding: '4px 8px', fontSize: '14px', lineHeight: 1 }}
              >
                ✕
              </button>
            </div>

            {/* 1. Plan of the Task */}
            <div style={{ background: 'var(--field)', border: '1px solid var(--line)', borderRadius: '9px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <span style={{ font: '600 10.5px "JetBrains Mono", monospace', textTransform: 'uppercase', color: 'var(--muted)', letterSpacing: '.06em' }}>
                📋 Task Plan & Objective
              </span>
              <div style={{ fontSize: '13px', lineHeight: 1.5, color: '#e9eef5' }}>
                {floatingCardTask.objective}
              </div>
              {floatingCardTask.dependencies.length > 0 && (
                <div style={{ fontSize: '11px', color: 'var(--muted)', marginTop: '4px' }}>
                  <b>Dependencies:</b> {floatingCardTask.dependencies.join(', ')}
                </div>
              )}
            </div>

            {/* 2. Command Sent (Collapsible Window) */}
            <CollapsibleCodeBlock
              title="COMMAND / PROMPT SENT"
              icon="💻"
              code={getTaskCommandFallback(floatingCardTask)}
              expanded={commandExpanded}
              onToggle={() => setCommandExpanded(!commandExpanded)}
            />

            {/* 3. Result Returned (Collapsible Window) */}
            <CollapsibleCodeBlock
              title="RESULT RETURNED / EVIDENCE"
              icon="📥"
              code={getTaskResultFallback(floatingCardTask)}
              expanded={resultExpanded}
              onToggle={() => setResultExpanded(!resultExpanded)}
            />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
              <div>
                {floatingCardTask.workerSessionId && (
                  <button
                    className="button button--quiet"
                    type="button"
                    onClick={() => {
                      onOpenSession(floatingCardTask.workerSessionId!)
                      setFloatingCardTask(null)
                    }}
                  >
                    Open Session
                  </button>
                )}
              </div>
              <button
                className="button button--accent"
                type="button"
                onClick={() => setFloatingCardTask(null)}
              >
                Close
              </button>
            </div>
        </div>
      )}

      {/* Floating Chat Button and Draggable Panel */}
      {chat && (
        <ExecutionChatPanel
          chat={chat}
          context={{
            goalTitle: effectiveGoal.title,
            taskSeq: selectedTask.seq,
            taskTitle: selectedTask.title,
            providerId: selectedTask.providerId,
          }}
          open={actualChatOpen}
          onOpenChange={actualOnChatOpenChange}
          position={actualChatPos}
          onPositionChange={actualOnChatPositionChange}
          scopeRef={scopeRef}
        />
      )}
    </div>
  )
}
