import { useEffect, useState } from 'react'
import { apiFetch } from '../api'

interface MediaViewerProps {
  path: string
  name: string
  kind: 'audio' | 'video'
  size?: number
  onSendToChat?: (path: string) => void
}

function formatBytes(bytes?: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function MediaViewer({ path, name, kind, size, onSendToChat }: MediaViewerProps) {
  const [mediaUrl, setMediaUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    setMediaUrl(null)

    apiFetch(`/api/files/media-token?path=${encodeURIComponent(path)}`)
      .then(async (res) => {
        if (!active) return
        const body = await res.json() as { url?: string; error?: string }
        if (!res.ok || !body.url) throw new Error(body.error ?? `Unable to load ${kind} (${res.status})`)
        setMediaUrl(body.url)
      })
      .catch((reason: unknown) => {
        if (!active) return
        setError(reason instanceof Error ? reason.message : `Unable to load ${kind}`)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => { active = false }
  }, [path, kind])

  function handleCopyPath() {
    void navigator.clipboard.writeText(path)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2_000)
  }

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      minHeight: '520px',
      background: '#0a0f14',
      borderRadius: '8px',
      border: '1px solid var(--border)',
      overflow: 'hidden',
    }}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '8px 14px',
        background: 'var(--panel-2)',
        borderBottom: '1px solid var(--border)',
        flexWrap: 'wrap',
        gap: '8px',
        fontSize: '11px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <span style={{ fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {kind === 'video' ? '🎬' : '🎵'} {name}
          </span>
          {size !== undefined && size > 0 && (
            <span style={{ color: 'var(--text-muted)' }}>{formatBytes(size)}</span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            className="button button--quiet"
            onClick={handleCopyPath}
            title="Copy path to clipboard"
            style={{ padding: '3px 8px', fontSize: '11px' }}
          >
            {copied ? '✓ Copied' : '📋 Path'}
          </button>
          {mediaUrl && (
            <>
              <a
                href={mediaUrl}
                download={name}
                className="button button--quiet"
                title={`Download ${kind} file`}
                style={{ padding: '3px 8px', fontSize: '11px', textDecoration: 'none' }}
              >
                ⤓ Save
              </a>
              <a
                href={mediaUrl}
                target="_blank"
                rel="noreferrer"
                className="button button--quiet"
                title="Open in new browser tab"
                style={{ padding: '3px 8px', fontSize: '11px', textDecoration: 'none' }}
              >
                ↗ Tab
              </a>
            </>
          )}
          {onSendToChat && (
            <button
              type="button"
              className="button button--primary"
              onClick={() => onSendToChat(path)}
              title={`Reference this ${kind} file in chat with Pi`}
              style={{ padding: '3px 10px', fontSize: '11px', fontWeight: 600 }}
            >
              💬 Send to Chat
            </button>
          )}
        </div>
      </div>

      <div style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        background: 'radial-gradient(#141c24 1px, transparent 1px), #0a0f14',
        backgroundSize: '16px 16px',
      }}>
        {loading && (
          <div style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
            Preparing {kind} stream…
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--warning, #ff6b6b)', fontSize: '12px', textAlign: 'center' }}>
            <p style={{ margin: '0 0 6px', fontWeight: 600 }}>Failed to load {kind}</p>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{error}</span>
          </div>
        )}

        {!loading && !error && mediaUrl && kind === 'video' && (
          <video
            key={mediaUrl}
            src={mediaUrl}
            controls
            playsInline
            preload="metadata"
            onError={() => setError('Browser could not decode this video format.')}
            style={{
              maxWidth: '100%',
              maxHeight: '760px',
              width: '100%',
              borderRadius: '8px',
              background: '#000',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
            }}
          />
        )}

        {!loading && !error && mediaUrl && kind === 'audio' && (
          <div style={{
            width: 'min(100%, 540px)',
            padding: '24px',
            background: 'var(--panel-2)',
            border: '1px solid var(--border)',
            borderRadius: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            boxShadow: '0 8px 32px rgba(0, 0, 0, 0.45)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '28px', lineHeight: 1 }}>🎵</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
                <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginTop: '2px' }}>{path}</div>
              </div>
            </div>
            <audio
              key={mediaUrl}
              src={mediaUrl}
              controls
              preload="metadata"
              onError={() => setError('Browser could not decode this audio format.')}
              style={{ width: '100%' }}
            />
          </div>
        )}
      </div>
    </div>
  )
}
