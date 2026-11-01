import { useEffect, useMemo, useState } from 'react'
import {
  useWorkerRoster,
  type ReasoningEffort,
  type WorkerProviderId,
  type WorkerRoleConfig,
  type WorkerRoleId,
} from '../hooks/useWorkerRoster'

const THINKING_LEVELS: { id: ReasoningEffort; label: string }[] = [
  { id: 'none', label: 'None (Default)' },
  { id: 'low', label: 'Low effort' },
  { id: 'medium', label: 'Medium effort' },
  { id: 'high', label: 'High effort' },
]

export function WorkerRosterSettingsCard() {
  const {
    snapshot,
    loading,
    scanning,
    saving,
    error,
    successMessage,
    saveRoles,
    scanModels,
    addCustomModel,
    resetDefaults,
  } = useWorkerRoster()

  const [draftRoles, setDraftRoles] = useState<WorkerRoleConfig[]>([])
  const [showCustomModal, setShowCustomModal] = useState(false)
  const [customProvider, setCustomProvider] = useState<WorkerProviderId>('antigravity-cli')
  const [customModelId, setCustomModelId] = useState('')
  const [customModelName, setCustomModelName] = useState('')

  useEffect(() => {
    if (snapshot?.roles) {
      setDraftRoles(snapshot.roles)
    }
  }, [snapshot?.roles])

  const catalogMap = useMemo(() => {
    const map = new Map<WorkerProviderId, { id: string; name: string; recommended?: boolean; reasoningSupported?: boolean }[]>()
    if (snapshot?.catalog) {
      for (const entry of snapshot.catalog) {
        map.set(entry.providerId, entry.models)
      }
    }
    return map
  }, [snapshot?.catalog])

  const isDirty = useMemo(() => {
    if (!snapshot?.roles || draftRoles.length !== snapshot.roles.length) return false
    return JSON.stringify(draftRoles) !== JSON.stringify(snapshot.roles)
  }, [draftRoles, snapshot?.roles])

  const handleProviderChange = (roleId: WorkerRoleId, newProviderId: WorkerProviderId) => {
    setDraftRoles((prev) =>
      prev.map((r) => {
        if (r.roleId !== roleId) return r
        const availableModels = catalogMap.get(newProviderId) ?? []
        // Check if current model exists under new provider
        const exists = availableModels.some((m) => m.id === r.model)
        const fallback = availableModels.find((m) => m.recommended)?.id ?? availableModels[0]?.id ?? ''
        return {
          ...r,
          providerId: newProviderId,
          model: exists ? r.model : fallback,
        }
      })
    )
  }

  const handleModelChange = (roleId: WorkerRoleId, newModel: string) => {
    if (newModel === '__add_custom__') {
      const targetRole = draftRoles.find((r) => r.roleId === roleId)
      if (targetRole) {
        setCustomProvider(targetRole.providerId)
        setShowCustomModal(true)
      }
      return
    }
    setDraftRoles((prev) =>
      prev.map((r) => (r.roleId === roleId ? { ...r, model: newModel } : r))
    )
  }

  const handleThinkingChange = (roleId: WorkerRoleId, level: ReasoningEffort) => {
    setDraftRoles((prev) =>
      prev.map((r) => (r.roleId === roleId ? { ...r, thinkingLevel: level } : r))
    )
  }

  const handleSave = async () => {
    await saveRoles(draftRoles)
  }

  const handleScan = async () => {
    await scanModels()
  }

  const handleAddCustomModelSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!customModelId.trim()) return
    const ok = await addCustomModel(customProvider, customModelId.trim(), customModelName.trim() || undefined)
    if (ok) {
      setCustomModelId('')
      setCustomModelName('')
      setShowCustomModal(false)
    }
  }

  if (loading && !snapshot) {
    return (
      <section className="system-section">
        <header>
          <div>
            <span className="eyebrow">Worker Configuration</span>
            <h2>Worker Roster & Dynamic Model Selection</h2>
          </div>
        </header>
        <div style={{ padding: '16px', color: 'var(--text-muted)' }}>Loading worker roster…</div>
      </section>
    )
  }

  return (
    <section className="system-section" style={{ gridColumn: '1 / -1' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <span className="eyebrow">Worker Configuration & Autonomous Team Matrix</span>
          <h2>Worker Roster & Dynamic CLI Matrix</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: '0.88rem', maxWidth: '780px' }}>
            Strict role specialization rules. Selecting a CLI immediately populates compatible models.
            Use <strong>Scan & Update Models with Pi</strong> to discover the latest AI models directly from your environment.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            className="button button--quiet"
            type="button"
            onClick={handleScan}
            disabled={scanning || saving}
            title="Query Pi and CLI providers to discover newly available models"
          >
            {scanning ? '🔄 Scanning with Pi…' : '🔄 Scan & Update Models with Pi'}
          </button>
          <button
            className="button button--quiet"
            type="button"
            onClick={() => setShowCustomModal(true)}
            disabled={saving}
          >
            ＋ Add Custom Model
          </button>
          <button
            className="button button--quiet"
            type="button"
            onClick={resetDefaults}
            disabled={saving || scanning}
          >
            Reset Defaults
          </button>
          <button
            className="button button--primary"
            type="button"
            onClick={handleSave}
            disabled={!isDirty || saving}
            style={{ fontWeight: 600 }}
          >
            {saving ? 'Saving…' : isDirty ? 'Save Roster (Unsaved Changes)' : 'Roster Saved'}
          </button>
        </div>
      </header>

      {error && (
        <div style={{ margin: '12px 0', padding: '10px 14px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)', borderRadius: '6px', color: '#fca5a5', fontSize: '0.88rem' }}>
          ⚠️ {error}
        </div>
      )}

      {successMessage && (
        <div style={{ margin: '12px 0', padding: '10px 14px', background: 'rgba(34, 197, 94, 0.15)', border: '1px solid rgba(34, 197, 94, 0.4)', borderRadius: '6px', color: '#86efac', fontSize: '0.88rem' }}>
          ✓ {successMessage}
        </div>
      )}

      {/* Roster Table */}
      <div style={{ overflowX: 'auto', marginTop: '14px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.88rem' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-subtle, rgba(255,255,255,0.08))', color: 'var(--text-muted)' }}>
              <th style={{ padding: '10px 12px', minWidth: '180px' }}>Worker Role</th>
              <th style={{ padding: '10px 12px', minWidth: '190px' }}>CLI Provider</th>
              <th style={{ padding: '10px 12px', minWidth: '220px' }}>Assigned Model</th>
              <th style={{ padding: '10px 12px', minWidth: '150px' }}>Thinking Level</th>
              <th style={{ padding: '10px 12px', minWidth: '220px' }}>Role Purpose & Constraints</th>
            </tr>
          </thead>
          <tbody>
            {draftRoles.map((role) => {
              const availableModels = catalogMap.get(role.providerId) ?? []
              const hasCurrentModel = availableModels.some((m) => m.id === role.model)

              return (
                <tr
                  key={role.roleId}
                  style={{
                    borderBottom: '1px solid var(--border-subtle, rgba(255,255,255,0.05))',
                    transition: 'background 0.15s ease',
                  }}
                >
                  {/* Role column */}
                  <td style={{ padding: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '1.25rem' }}>{role.icon}</span>
                      <div>
                        <strong style={{ display: 'block', color: 'var(--text-bright, #fff)', fontSize: '0.92rem' }}>
                          {role.name}
                        </strong>
                        <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                          {role.mode}
                        </span>
                      </div>
                    </div>
                  </td>

                  {/* CLI Provider Dependent Dropdown */}
                  <td style={{ padding: '12px' }}>
                    <select
                      value={role.providerId}
                      onChange={(e) => handleProviderChange(role.roleId, e.target.value as WorkerProviderId)}
                      style={{
                        width: '100%',
                        padding: '6px 10px',
                        background: 'var(--surface-sunken, rgba(0,0,0,0.3))',
                        border: '1px solid var(--border-normal, rgba(255,255,255,0.15))',
                        borderRadius: '6px',
                        color: 'inherit',
                        fontSize: '0.85rem',
                      }}
                    >
                      <option value="antigravity-cli">Antigravity CLI (agy)</option>
                      <option value="codex-cli">Codex CLI (codex)</option>
                      <option value="claude-cli">Claude CLI (claude)</option>
                      <option value="sub-pi">Sub-PI (Native Pi)</option>
                    </select>
                  </td>

                  {/* Model Dependent Dropdown */}
                  <td style={{ padding: '12px' }}>
                    <select
                      value={role.model}
                      onChange={(e) => handleModelChange(role.roleId, e.target.value)}
                      style={{
                        width: '100%',
                        padding: '6px 10px',
                        background: 'var(--surface-sunken, rgba(0,0,0,0.3))',
                        border: '1px solid var(--border-normal, rgba(255,255,255,0.15))',
                        borderRadius: '6px',
                        color: 'inherit',
                        fontSize: '0.85rem',
                      }}
                    >
                      {!hasCurrentModel && role.model && (
                        <option value={role.model}>
                          Custom: {role.model}
                        </option>
                      )}
                      {availableModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} {m.recommended ? ' ★' : ''} {m.reasoningSupported ? ' 🧠' : ''}
                        </option>
                      ))}
                      <option value="__add_custom__">＋ Add custom model…</option>
                    </select>
                  </td>

                  {/* Thinking Level */}
                  <td style={{ padding: '12px' }}>
                    <select
                      value={role.thinkingLevel}
                      onChange={(e) => handleThinkingChange(role.roleId, e.target.value as ReasoningEffort)}
                      style={{
                        width: '100%',
                        padding: '6px 10px',
                        background: 'var(--surface-sunken, rgba(0,0,0,0.3))',
                        border: '1px solid var(--border-normal, rgba(255,255,255,0.15))',
                        borderRadius: '6px',
                        color: 'inherit',
                        fontSize: '0.85rem',
                      }}
                    >
                      {THINKING_LEVELS.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </td>

                  {/* Role Purpose */}
                  <td style={{ padding: '12px', color: 'var(--text-muted)', fontSize: '0.82rem', lineHeight: '1.4' }}>
                    {role.description}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Catalog Metadata Footer */}
      <footer style={{ marginTop: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
        <div>
          <span>★ Recommended &nbsp;|&nbsp; 🧠 Reasoning Capable &nbsp;|&nbsp; Total Catalog Models: <strong>{snapshot?.catalog.reduce((acc, c) => acc + c.models.length, 0) ?? 0}</strong></span>
        </div>
        <div>
          <span>Catalog last synced: {snapshot?.lastScannedAt ? new Date(snapshot.lastScannedAt).toLocaleString() : 'Not scanned'}</span>
        </div>
      </footer>

      {/* Custom Model Modal Dialog */}
      {showCustomModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.7)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
          }}
          onClick={() => setShowCustomModal(false)}
        >
          <div
            style={{
              background: 'var(--surface-raised, #18191e)',
              border: '1px solid var(--border-subtle, rgba(255,255,255,0.15))',
              borderRadius: '8px',
              padding: '24px',
              width: 'min(440px, 90vw)',
              boxShadow: '0 16px 36px rgba(0,0,0,0.5)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 12px', fontSize: '1.1rem' }}>Add Custom Model</h3>
            <p style={{ margin: '0 0 16px', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              Add a newly released model ID or fine-tune. It will immediately appear in the dependent model dropdown for that CLI.
            </p>
            <form onSubmit={handleAddCustomModelSubmit}>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '0.8rem', marginBottom: '4px', color: 'var(--text-muted)' }}>
                  Target CLI Provider
                </label>
                <select
                  value={customProvider}
                  onChange={(e) => setCustomProvider(e.target.value as WorkerProviderId)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    background: 'var(--surface-sunken, rgba(0,0,0,0.3))',
                    border: '1px solid var(--border-normal, rgba(255,255,255,0.15))',
                    borderRadius: '6px',
                    color: 'inherit',
                  }}
                >
                  <option value="antigravity-cli">Antigravity CLI (agy)</option>
                  <option value="codex-cli">Codex CLI (codex)</option>
                  <option value="claude-cli">Claude CLI (claude)</option>
                  <option value="sub-pi">Sub-PI (Native Pi)</option>
                </select>
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '0.8rem', marginBottom: '4px', color: 'var(--text-muted)' }}>
                  Model ID (CLI argument)
                </label>
                <input
                  type="text"
                  placeholder="e.g. gemini-4.0-flash or gpt-4.5-preview"
                  value={customModelId}
                  onChange={(e) => setCustomModelId(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    background: 'var(--surface-sunken, rgba(0,0,0,0.3))',
                    border: '1px solid var(--border-normal, rgba(255,255,255,0.15))',
                    borderRadius: '6px',
                    color: 'inherit',
                  }}
                  autoFocus
                  required
                />
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '0.8rem', marginBottom: '4px', color: 'var(--text-muted)' }}>
                  Display Name (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. Gemini 4.0 Flash Frontier"
                  value={customModelName}
                  onChange={(e) => setCustomModelName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    background: 'var(--surface-sunken, rgba(0,0,0,0.3))',
                    border: '1px solid var(--border-normal, rgba(255,255,255,0.15))',
                    borderRadius: '6px',
                    color: 'inherit',
                  }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button
                  className="button button--quiet"
                  type="button"
                  onClick={() => setShowCustomModal(false)}
                >
                  Cancel
                </button>
                <button
                  className="button button--primary"
                  type="submit"
                  disabled={!customModelId.trim() || saving}
                >
                  {saving ? 'Adding…' : 'Add Model'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  )
}
