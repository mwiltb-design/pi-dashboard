import { useCallback, useEffect, useState } from 'react'
import type { WorkerTask } from '../hooks/useWorkers'
import { useWorkerRoster, type TaskType } from '../hooks/useWorkerRoster'
import { apiFetch } from '../api'

type Objective = { title: string; prompt: string; taskType: TaskType; web?: boolean; criteria?: string }
type Step = Objective & {
  stepIndex: number; providerId?: string; modelId?: string; tier?: string; reviewOf?: string
  failure?: string; taskId?: string; status: string; evaluation?: { verdict: string; notes: string }
}
type Plan = { id: string; title: string; complexity: string; steps: Step[] }
interface Props {
  tasks: WorkerTask[]
  onSelectTaskId: (taskId: string) => void
  onStartTask: (input: { planId: string; stepIndex: number; prompt: string }) => Promise<boolean>
}

const blank = (): Objective => ({ title: '', prompt: '', taskType: 'implement' })
const types = { research: 'Research', plan: 'Plan', implement: 'Implement', review: 'Review' }
function TypeField({ step, change }: { step: Objective; change: (p: Partial<Objective>) => void }) {
  return <label>Task type<select value={step.web ? 'web' : step.taskType}
    onChange={e => change({ taskType: e.target.value === 'web' ? 'research' : e.target.value as TaskType, web: e.target.value === 'web' })}>
    {Object.entries(types).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    <option value="web">Research · web</option>
  </select></label>
}

export function PlanGraphCard({ tasks, onSelectTaskId, onStartTask }: Props) {
  const { snapshot } = useWorkerRoster()
  const [plan, setPlan] = useState<Plan | null>(null)
  const [draft, setDraft] = useState<Objective[]>([])
  const [title, setTitle] = useState('')
  const [complexity, setComplexity] = useState('moderate')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expand, setExpand] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/plan')
      if (res.ok) setPlan(await res.json())
    } catch { /* retry on next poll */ }
  }, [])
  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 2500)
    return () => clearInterval(id)
  }, [load])

  async function change(method: string, body?: object, path = '') {
    setBusy(true)
    setError('')
    try {
      const response = await apiFetch('/api/plan' + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Unable to update plan')
      setPlan(method === 'DELETE' ? null : data)
      if (method === 'POST') {
        setDraft([])
        await onStartTask({ planId: data.id, stepIndex: 1, prompt: data.steps[0].prompt })
        await load()
      }
    } catch (e) { setError(String(e)) } finally { setBusy(false) }
  }
  const done = plan?.steps.filter(s => s.status === 'completed').length ?? 0
  const count = plan?.steps.length ?? 0
  return <section className="system-section objective-board">
    <header>
      <div><span className="eyebrow">Multistep board{plan ? ' · ' + plan.complexity : ''}</span>
        <h2>{plan?.title || 'Plan outline'}</h2>
        <p>{plan ? done + ' of ' + count + ' objectives accepted' : 'Pi creates a board for Moderate and Complex work. You can also start one here.'}</p>
      </div>
      {plan ? <div style={{ display: 'flex', gap: 6 }}>
        <button className="button" onClick={() => setExpand(!expand)}>{expand ? 'Collapse all' : 'Expand all'}</button>
        <button className="button" disabled={busy} onClick={() => { if (confirm('Clear this board? Worker history will remain.')) void change('DELETE') }}>Clear</button>
      </div> : !draft.length && <>
        <button className="button" onClick={() => setDraft([
          { ...blank(), taskType: 'research', title: 'Identify affected files and constraints' },
          { ...blank(), title: 'Make the change and run focused checks' },
        ])}>Use template</button>
        <button className="button button--primary" onClick={() => setDraft([blank()])}>Create plan</button>
      </>}
    </header>
    {error && <div role="alert" className="system-inline-warning">{error}</div>}
    {!plan && draft.length > 0 && <form onSubmit={e => {
      e.preventDefault()
      void change('POST', { title, complexity, steps: draft.map(s => ({ ...s, prompt: s.prompt || title + ' — ' + s.title })) })
    }}>
      <div className="objective-editor">
        <label>Goal<input required value={title} onChange={e => setTitle(e.target.value)} /></label>
        <label>Complexity<select value={complexity} onChange={e => setComplexity(e.target.value)}>
          <option value="moderate">Moderate</option><option value="complex">Complex</option><option value="escalated">Escalated</option>
        </select></label>
      </div>
      {draft.map((s, i) => {
        const update = (patch: Partial<Objective>) => setDraft(draft.map((item, index) => i === index ? { ...item, ...patch } : item))
        return <div className="objective-editor" key={i}>
          <label>Objective {i + 1}<input required value={s.title} onChange={e => update({ title: e.target.value })} /></label>
          <TypeField step={s} change={update} />
          <label>Acceptance criteria<input value={s.criteria || ''} onChange={e => update({ criteria: e.target.value })} /></label>
          <button type="button" className="button" disabled={draft.length < 2} onClick={() => setDraft(draft.filter(item => item !== s))}>Remove</button>
          <label className="objective-wide">Instructions<textarea rows={2} value={s.prompt} onChange={e => update({ prompt: e.target.value })} /></label>
        </div>
      })}
      <div className="worker-actions">
        <button type="button" className="button" onClick={() => setDraft([...draft, blank()])}>Add objective</button>
        <button type="button" className="button" onClick={() => setDraft([])}>Cancel</button>
        <button className="button button--primary" disabled={busy}>Start first step</button>
      </div>
    </form>}
    {plan && <progress value={done} max={count || 1} aria-label="Accepted objectives" />}
    {plan?.steps.map(s => {
      const task = tasks.find(t => t.id === s.taskId)
      const locked = ['completed','running','awaiting-pi'].includes(s.status)
      const provider = s.providerId === 'primary' ? 'Pi' : snapshot?.catalog.find(c => c.providerId === s.providerId)?.providerName || s.providerId
      const patch = (value: object) => void change('PATCH', value, '/step/' + s.stepIndex)
      const live = s.status === 'running' ? task?.status : undefined
      const failed = s.status === 'failed' || ['failed','interrupted','timed-out','cancelled'].includes(live ?? '')
      const status = s.status === 'awaiting-pi' || live === 'completed' ? 'Awaiting Pi' : live || s.status
      const failure = failed && (s.failure || task?.error)
      return <details key={plan.id + s.stepIndex + String(expand)} open={expand} className="objective-row">
        <summary>
          <small>{String(s.stepIndex).padStart(2,'0')}</small>
          <div><strong>{s.title}</strong>
            <small>{[s.web ? 'Web research' : types[s.taskType], provider || 'Pi chooses', s.tier, s.modelId || task?.model?.id].filter(Boolean).join(' · ')}</small>
          </div>
          <small className={failed ? 'failed' : s.status}>{status}</small>
        </summary>
        <div className="objective-fields">
          {failure && <p className="objective-wide failed">{failure}</p>}
          {s.reviewOf && <p className="objective-wide">Independent review of {s.reviewOf} work</p>}
          {!locked && !s.reviewOf && <TypeField step={s} change={patch} />}
          {!locked && <label>Worker<select value={s.providerId ? s.providerId + ':' + s.tier : ''}
            onChange={e => { const [providerId, tier] = e.target.value.split(':'); patch({ providerId, tier }) }}>
            <option value="">Pi chooses</option>
            {snapshot?.slots.filter(slot => slot.model && snapshot.enabled?.[slot.providerId] !== false).map(slot =>
              <option key={slot.providerId + slot.tier} value={slot.providerId + ':' + slot.tier}>
                {snapshot.catalog.find(c => c.providerId === slot.providerId)?.providerName} · {slot.tier}
              </option>)}
          </select></label>}
          <p className="objective-wide"><strong>Acceptance criteria</strong><br />{s.criteria || s.title}</p>
          {locked ? <p className="objective-wide">{s.prompt}</p> :
            <label className="objective-wide">Instructions<textarea key={s.prompt} rows={4} defaultValue={s.prompt}
              onBlur={e => { if (e.target.value.trim() && e.target.value !== s.prompt) patch({ prompt: e.target.value }) }} /></label>}
          {s.evaluation && <p className="objective-wide"><strong>Pi · {s.evaluation.verdict}</strong><br />{s.evaluation.notes}</p>}
          <button className="button" onClick={() => void navigator.clipboard.writeText(s.prompt)}>Copy instructions</button>
          {s.taskId && <button className="button" onClick={() => onSelectTaskId(s.taskId!)}>View worker task</button>}
        </div>
      </details>
    })}
  </section>
}
