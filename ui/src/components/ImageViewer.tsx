import { useState, useRef, useEffect } from 'react'
import { apiFetch } from '../api'

interface ImageViewerProps {
  path: string
  name: string
  size?: number
  previewContent?: string | null
  onSendToChat?: (path: string) => void
}

function formatBytes(bytes?: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function ImageViewer({ path, name, size, previewContent, onSendToChat }: ImageViewerProps) {
  const [zoom, setZoom] = useState(1)
  const [fitMode, setFitMode] = useState<'fit' | 'actual' | 'custom'>('fit')
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [imageSrc, setImageSrc] = useState<string | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)

  const directRawUrl = `/api/files/raw?path=${encodeURIComponent(path)}`

  // Reset zoom and fit on path change, load data URL or authenticated blob
  useEffect(() => {
    let active = true
    let blobUrlToRevoke: string | null = null

    setZoom(1)
    setFitMode('fit')
    setDimensions(null)
    setError(false)

    // Primary path: if server returned base64 data URL in previewContent, use it directly (zero extra network call & auth-safe)
    if (previewContent && previewContent.startsWith('data:image/')) {
      setImageSrc(previewContent)
      setLoading(false)
      return () => {}
    }

    // Fallback: fetch via apiFetch to include session credentials and create a blob URL
    setLoading(true)
    apiFetch(directRawUrl)
      .then(async (res) => {
        if (!active) return
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const blob = await res.blob()
        if (!active) return
        const url = URL.createObjectURL(blob)
        blobUrlToRevoke = url
        setImageSrc(url)
        setLoading(false)
      })
      .catch(() => {
        if (!active) return
        if (!previewContent) {
          setError(true)
        }
        setLoading(false)
      })

    return () => {
      active = false
      if (blobUrlToRevoke) {
        URL.revokeObjectURL(blobUrlToRevoke)
      }
    }
  }, [path, previewContent, directRawUrl])

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget
    setDimensions({ width: img.naturalWidth, height: img.naturalHeight })
    setLoading(false)
  }

  const handleImageError = () => {
    setLoading(false)
    setError(true)
  }

  const handleZoomIn = () => {
    setFitMode('custom')
    setZoom((z) => Math.min(Math.round((z + 0.25) * 100) / 100, 5))
  }

  const handleZoomOut = () => {
    setFitMode('custom')
    setZoom((z) => Math.max(Math.round((z - 0.25) * 100) / 100, 0.25))
  }

  const handleResetZoom = () => {
    setFitMode('actual')
    setZoom(1)
  }

  const handleFitToScreen = () => {
    setFitMode('fit')
    setZoom(1)
  }

  const handleCopyPath = () => {
    void navigator.clipboard.writeText(path)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const handleDownload = () => {
    const a = document.createElement('a')
    a.href = imageSrc || directRawUrl
    a.download = name || 'image'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  const effectiveUrl = imageSrc || directRawUrl

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      minHeight: '850px',
      background: '#0a0f14',
      borderRadius: '8px',
      border: '1px solid var(--border)',
      overflow: 'hidden',
    }}>
      {/* Top Toolbar */}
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
        {/* File Metadata */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontWeight: 600, color: 'var(--text)' }}>{name}</span>
          {dimensions && (
            <span style={{ color: 'var(--text-muted)', background: 'var(--bg)', padding: '2px 6px', borderRadius: '4px', border: '1px solid var(--border)' }}>
              {dimensions.width} × {dimensions.height} px
            </span>
          )}
          {size && (
            <span style={{ color: 'var(--text-muted)' }}>
              {formatBytes(size)}
            </span>
          )}
        </div>

        {/* Zoom & View Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <button
            type="button"
            className="button button--quiet"
            onClick={handleZoomOut}
            disabled={zoom <= 0.25}
            title="Zoom Out"
            style={{ padding: '3px 8px', fontSize: '11px', fontWeight: 'bold' }}
          >
            −
          </button>
          <span style={{ minWidth: '42px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '11px' }}>
            {fitMode === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`}
          </span>
          <button
            type="button"
            className="button button--quiet"
            onClick={handleZoomIn}
            disabled={zoom >= 5}
            title="Zoom In"
            style={{ padding: '3px 8px', fontSize: '11px', fontWeight: 'bold' }}
          >
            +
          </button>
          <button
            type="button"
            className={`button ${fitMode === 'fit' ? 'button--primary' : 'button--quiet'}`}
            onClick={handleFitToScreen}
            title="Fit to Container"
            style={{ padding: '3px 8px', fontSize: '11px' }}
          >
            Fit
          </button>
          <button
            type="button"
            className={`button ${fitMode === 'actual' ? 'button--primary' : 'button--quiet'}`}
            onClick={handleResetZoom}
            title="Actual Size (100%)"
            style={{ padding: '3px 8px', fontSize: '11px' }}
          >
            100%
          </button>

          <div style={{ width: '1px', height: '16px', background: 'var(--border)', margin: '0 4px' }} />

          {/* Action buttons */}
          <button
            type="button"
            className="button button--quiet"
            onClick={handleCopyPath}
            title="Copy path to clipboard"
            style={{ padding: '3px 8px', fontSize: '11px' }}
          >
            {copied ? '✓ Copied' : '📋 Path'}
          </button>
          <button
            type="button"
            className="button button--quiet"
            onClick={handleDownload}
            title="Download image file"
            style={{ padding: '3px 8px', fontSize: '11px' }}
          >
            ⤓ Save
          </button>
          <a
            href={effectiveUrl}
            target="_blank"
            rel="noreferrer"
            className="button button--quiet"
            title="Open in new browser tab"
            style={{ padding: '3px 8px', fontSize: '11px', textDecoration: 'none' }}
          >
            ↗ Tab
          </a>

          {onSendToChat && (
            <button
              type="button"
              className="button button--primary"
              onClick={() => onSendToChat(path)}
              title="Reference this image in chat with Pi"
              style={{ padding: '3px 10px', fontSize: '11px', fontWeight: 600 }}
            >
              💬 Send to Chat
            </button>
          )}
        </div>
      </div>

      {/* Image Canvas / Viewport */}
      <div
        ref={containerRef}
        style={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'auto',
          position: 'relative',
          padding: '24px',
          background: 'radial-gradient(#141c24 1px, transparent 1px), #0a0f14',
          backgroundSize: '16px 16px',
        }}
      >
        {loading && (
          <div style={{ color: 'var(--text-muted)', fontSize: '12px' }}>
            Loading image preview…
          </div>
        )}

        {error && (
          <div style={{ color: 'var(--warning, #ff6b6b)', fontSize: '12px', textAlign: 'center' }}>
            <p style={{ margin: '0 0 6px', fontWeight: 600 }}>Failed to load image</p>
            <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>The file might be corrupted or in an unsupported format.</span>
          </div>
        )}

        {effectiveUrl && (
          <img
            ref={imageRef}
            src={effectiveUrl}
            alt={name}
            onLoad={handleImageLoad}
            onError={handleImageError}
            style={{
              display: loading || error ? 'none' : 'block',
              maxWidth: fitMode === 'fit' ? '100%' : 'none',
              maxHeight: fitMode === 'fit' ? '100%' : 'none',
              width: fitMode === 'custom' || fitMode === 'actual' ? `${(dimensions?.width ?? 100) * zoom}px` : 'auto',
              height: fitMode === 'custom' || fitMode === 'actual' ? `${(dimensions?.height ?? 100) * zoom}px` : 'auto',
              objectFit: 'contain',
              borderRadius: '4px',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
              transition: fitMode === 'fit' ? 'none' : 'width 0.15s ease, height 0.15s ease',
            }}
          />
        )}
      </div>
    </div>
  )
}
