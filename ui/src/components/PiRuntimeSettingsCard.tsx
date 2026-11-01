import { useState, type FormEvent } from 'react'
import { apiFetch } from '../api'
import { useSystemStatus } from '../hooks/useSystemStatus'

export function PiRuntimeSettingsCard() {
  const { snapshot, refresh } = useSystemStatus()
  const [customPath, setCustomPath] = useState(snapshot?.backend?.customPiPath ?? '')
  const [busy, setBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const piVersion = snapshot?.backend?.piVersion ?? '—'
  const activePath = snapshot?.backend?.piPath ?? '—'
  const activeSource = snapshot?.backend?.piSource ?? 'bundled'
  const currentCustomPath = snapshot?.backend?.customPiPath ?? ''

  async function handleSave(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setStatusMessage(null)
    setErrorMessage(null)

    try {
      const response = await apiFetch('/api/system/pi-runtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customPiPath: customPath.trim() }),
      })

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Failed to update Pi runtime')
      }

      setStatusMessage(customPath.trim() ? `Successfully switched Pi runtime to: ${customPath.trim()}` : 'Reset runtime to bundled Pi package.')
      await refresh()
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unknown error updating Pi runtime')
    } finally {
      setBusy(false)
    }
  }

  async function handleReset() {
    setBusy(true)
    setStatusMessage(null)
    setErrorMessage(null)

    try {
      const response = await apiFetch('/api/system/pi-runtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customPiPath: '' }),
      })

      const data = await response.json()
      if (!response.ok) {
        throw new Error(data.error || 'Failed to reset Pi runtime')
      }

      setCustomPath('')
      setStatusMessage('Restored bundled Pi runtime package (v1.4.0).')
      await refresh()
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unknown error resetting Pi runtime')
    } finally {
      setBusy(false)
    }
  }

  const sourceBadge = {
    bundled: { label: 'Bundled Package', color: 'var(--accent)', bg: 'rgba(34, 197, 94, 0.12)', border: 'rgba(34, 197, 94, 0.3)' },
    custom: { label: 'Custom Override', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)', border: 'rgba(245, 158, 11, 0.3)' },
    installed: { label: 'Installed Pi (~/.pi)', color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.12)', border: 'rgba(6, 182, 212, 0.3)' },
    env: { label: 'Environment (PI_CLI_PATH)', color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)', border: 'rgba(139, 92, 246, 0.3)' },
  }[activeSource] || { label: 'Active Pi', color: 'var(--accent)', bg: 'rgba(34, 197, 94, 0.12)', border: 'rgba(34, 197, 94, 0.3)' }

  return (
    <section className="system-section" style={{ gridColumn: '1 / -1' }}>
      <header>
        <div>
          <span className="eyebrow" style={{ color: 'var(--accent)' }}>Core Agent Engine</span>
          <h2>⚙️ Pi Agent Runtime & Custom Fork</h2>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span
            style={{
              padding: '3px 8px',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 600,
              color: sourceBadge.color,
              background: sourceBadge.bg,
              border: `1px solid ${sourceBadge.border}`,
            }}
          >
            {sourceBadge.label}
          </span>
          <code style={{ fontSize: '12px', fontWeight: 700, padding: '3px 8px' }}>
            {piVersion.startsWith('v') ? piVersion : `v${piVersion}`}
          </code>
        </div>
      </header>

      <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <p style={{ margin: 0, fontSize: '13px', color: 'var(--muted)', lineHeight: 1.5 }}>
          Foci Dashboard runs on the Pi coding agent. You can run the verified bundled package (v1.4.0) or point directly to a local development repository, customized fork, or standalone executable.
        </p>

        <div style={{ background: 'var(--bg-subtle, rgba(0,0,0,0.2))', border: '1px solid var(--line)', borderRadius: '8px', padding: '12px 14px' }}>
          <div style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--muted)', marginBottom: '4px' }}>
            Active Binary / Script Location
          </div>
          <code style={{ fontSize: '12px', wordBreak: 'break-all', display: 'block', color: 'var(--text)' }}>
            {activePath}
          </code>
        </div>

        {statusMessage && (
          <div style={{ padding: '10px 14px', borderRadius: '6px', background: 'rgba(34, 197, 94, 0.15)', border: '1px solid rgba(34, 197, 94, 0.4)', color: '#4ade80', fontSize: '12px' }}>
            ✓ {statusMessage}
          </div>
        )}

        {errorMessage && (
          <div style={{ padding: '10px 14px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#f87171', fontSize: '12px' }}>
            ⚠ {errorMessage}
          </div>
        )}

        {activeSource === 'env' && (
          <div style={{ padding: '10px 14px', borderRadius: '6px', background: 'rgba(139, 92, 246, 0.15)', border: '1px solid rgba(139, 92, 246, 0.4)', color: '#c084fc', fontSize: '12px' }}>
            ℹ Active path is controlled by the <code>PI_CLI_PATH</code> environment variable. To use the input below, unset <code>PI_CLI_PATH</code>.
          </div>
        )}

        <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text)' }}>
              Custom Pi Executable or CLI Script Path:
            </span>
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder="e.g. C:\dev\pi\packages\coding-agent\dist\cli.js or C:\dev\pi\bin\pi.exe"
              disabled={busy || activeSource === 'env'}
              style={{
                padding: '8px 12px',
                borderRadius: '6px',
                border: '1px solid var(--line)',
                background: 'var(--bg)',
                color: 'var(--text)',
                fontFamily: 'monospace',
                fontSize: '12px',
                width: '100%',
              }}
            />
          </label>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' }}>
            <button
              type="submit"
              className="button button--primary"
              disabled={busy || activeSource === 'env'}
            >
              {busy ? 'Applying & Restarting...' : 'Save & Switch Runtime'}
            </button>

            {currentCustomPath && (
              <button
                type="button"
                className="button button--quiet"
                onClick={handleReset}
                disabled={busy || activeSource === 'env'}
              >
                Reset to Bundled (v1.4.0)
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  )
}
