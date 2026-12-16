import { useState } from 'react'
import { useWorkerRoster, type WorkerSlot, type Preferences, type Preference } from '../hooks/useWorkerRoster'

export function WorkerRosterSettingsCard() {
  const { snapshot, saving, scanning, error, successMessage, scanModels, saveSlots } = useWorkerRoster()
  const [draft, setDraft] = useState<WorkerSlot[] | null>(null)
  const [bias, setBias] = useState<Preferences | null>(null)
  const slots = draft ?? snapshot?.slots ?? []
  const preferences = bias ?? snapshot?.preferences
  const busy = saving || scanning
  const invalid = slots.some(s => snapshot?.enabled?.[s.providerId] !== false && s.model && !snapshot?.catalog.find(c => c.providerId === s.providerId)?.models.some(m => m.id === s.model))
  const update = (slot: WorkerSlot, patch: Partial<WorkerSlot>) =>
    setDraft(slots.map(s => s === slot ? { ...s, ...patch } : s))

  return <section className="system-section worker-settings">
    <header><div><span className="eyebrow">All projects</span>
      <h2>Global worker models</h2>
      <p>Pi chooses a worker for each objective. Preferred workers get priority when suitable. Reserve workers handle exceptions.</p>
    </div></header>
    {preferences && snapshot?.catalog.map(({ providerId: id, providerName, models }) => {
      const enabled = snapshot.enabled?.[id] !== false
      return <div key={id} className="worker-settings__row">
        <div className="worker-settings__provider">
          <strong>{providerName}</strong>
          {enabled ? <select aria-label={providerName + ' preference'} value={preferences[id]} disabled={busy}
            onChange={e => setBias({ ...preferences, [id]: e.target.value as Preference })}>
            <option value="preferred">Preferred</option><option value="neutral">Neutral</option><option value="reserve">Reserve</option>
          </select> : <small>Disabled</small>}
        </div>
        {enabled ? slots.filter(s => s.providerId === id).map(slot => {
          const label = id === 'sub-pi' ? 'Workhorse' : slot.tier === 'advanced' ? 'Advanced' : 'Standard'
          const selected = models.find(m => m.id === slot.model)
          return <div className="worker-settings__slot" key={slot.tier}>
            <label><span>{label}</span>
              <select aria-label={providerName + ' ' + label} value={slot.model} disabled={busy}
                onChange={e => {
                  const model = e.target.value
                  const option = models.find(m => m.id === model)
                  const effort = slot.tier === 'advanced' ? 'high' : 'medium'
                  update(slot, { model, thinkingLevel: option?.reasoningSupported && (!option.efforts || option.efforts.includes(effort)) ? effort : 'none' })
                }}>
                <option value="">{models.length ? 'Unassigned' : 'Refresh to discover models'}</option>
                {!selected && slot.model && <option disabled value={slot.model}>Unavailable · {slot.model}</option>}
                {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>
            {selected?.reasoningSupported && <label><span>Effort</span>
              <select aria-label={providerName + ' ' + label + ' effort'} disabled={busy} value={slot.thinkingLevel}
                onChange={e => update(slot, { thinkingLevel: e.target.value as WorkerSlot['thinkingLevel'] })}>
                <option value="none">Default</option>
                {['low','medium','high'].filter(v => !selected.efforts || selected.efforts.includes(v)).map(v => <option key={v} value={v}>{v}</option>)}
              </select></label>}
          </div>
        }) : <small>Enable in Workers → Provider readiness to configure models.</small>}
      </div>
    })}
    {invalid && <div className="system-inline-warning">Refresh unavailable models or clear their assignments before saving.</div>}
    <footer className="worker-actions">
      <small role="status">{error || successMessage || (snapshot?.lastScannedAt ? 'Checked ' + new Date(snapshot.lastScannedAt).toLocaleString() : 'Refresh to load available models.')}</small>
      <button className="button button--quiet" disabled={busy} onClick={() => void scanModels()}>{scanning ? 'Checking…' : 'Refresh and validate'}</button>
      <button className="button button--primary" disabled={busy || (!draft && !bias) || invalid}
        onClick={async () => { if (preferences && await saveSlots(slots, preferences)) { setDraft(null); setBias(null) } }}>Save globally</button>
    </footer>
  </section>
}
