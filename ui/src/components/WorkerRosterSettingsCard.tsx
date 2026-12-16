import { useState } from 'react'
import { useWorkerRoster, type WorkerSlot } from '../hooks/useWorkerRoster'

export function WorkerRosterSettingsCard() {
  const { snapshot, saving, scanning, error, successMessage, scanModels, saveSlots } = useWorkerRoster()
  const [draft, setDraft] = useState<WorkerSlot[] | null>(null)
  const slots = draft ?? snapshot?.slots ?? []
  const busy = saving || scanning
  const models = (s: WorkerSlot) => snapshot?.catalog.find(c => c.providerId === s.providerId)?.models ?? []
  const invalid = (s: WorkerSlot) => s.model && !models(s).some(m => m.id === s.model)
  function change(index: number, patch: Partial<WorkerSlot>) {
    setDraft(slots.map((s, i) => i === index ? { ...s, ...patch } : s))
  }

  return <section className="system-section" style={{ gridColumn: '1 / -1' }}>
    <span className="eyebrow">All projects</span>
    <h2>Global worker models</h2>
    <p>One Sub-Pi workhorse and two tiers per CLI. Changes apply when queued work starts. Primary Pi stays separate.</p>
    <div style={{ display: 'grid', gap: 12, margin: '18px 0' }}>
      {slots.map((slot, i) => {
        const options = models(slot)
        const selected = options.find(m => m.id === slot.model)
        const label = slot.providerId === 'sub-pi' ? 'Sub-Pi · workhorse' : (slot.providerId === 'codex-cli' ? 'Codex' : 'Antigravity') + ' · ' + slot.tier
        return <div key={label} style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <strong style={{ flex: '0 0 190px' }}>{label}</strong>
          <select aria-label={label} style={{ flex: '3 1 220px', minWidth: 0, padding: 8 }} disabled={busy} value={slot.model}
            onChange={event => {
              const model = event.target.value
              const option = options.find(m => m.id === model)
              const effort = slot.tier === 'advanced' ? 'high' : 'medium'
              change(i, { model, thinkingLevel: option?.reasoningSupported && (!option.efforts || option.efforts.includes(effort)) ? effort : 'none' })
            }}>
            <option value="">{options.length ? 'Unassigned' : 'No models found · refresh to check'}</option>
            {invalid(slot) && <option disabled value={slot.model}>Unavailable · {slot.model}</option>}
            {options.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <select aria-label={label + ' reasoning effort'} style={{ flex: '1 1 140px', padding: 8 }} value={slot.thinkingLevel}
            disabled={busy || !selected?.reasoningSupported} onChange={e => change(i, { thinkingLevel: e.target.value as WorkerSlot['thinkingLevel'] })}>
            <option value="none">Model default</option>
            {['low','medium','high'].filter(e => !selected?.efforts || selected.efforts.includes(e)).map(e => <option key={e} value={e}>{e} effort</option>)}
          </select>
        </div>
      })}
    </div>
    <p>Validation uses Pi’s available models, the Codex cache and the Antigravity model list. Unassigned or unavailable slots cannot run.</p>
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <button className="button button--quiet" disabled={busy} onClick={() => void scanModels()}>{scanning ? 'Checking…' : 'Refresh and validate'}</button>
      <button className="button button--primary" disabled={busy || !draft || slots.some(invalid)} onClick={async () => { if (await saveSlots(slots)) setDraft(null) }}>Save globally</button>
    </div>
    {snapshot?.lastScannedAt && <small>Last checked {new Date(snapshot.lastScannedAt).toLocaleString()}</small>}
    {slots.some(invalid) && <p className="form-error">Replace or clear unavailable selections before saving.</p>}
    {error ? <p className="form-error">{error}</p> : <p role="status">{successMessage}</p>}
  </section>
}
