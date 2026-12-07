import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { useFiles, type FileEntry, type GitFileState } from '../hooks/useFiles'
import { useMemoryBank } from '../hooks/useMemoryBank'
import { Chip, Panel } from './Panel'
import { ImageViewer } from './ImageViewer'
import { MediaViewer } from './MediaViewer'
import type { FileChatContext } from './FilesChatPanel'
import type { EditorSelectionContext } from './FileEditor'

const SourceEditor = lazy(() => import('./FileEditor').then((module) => ({ default: module.SourceEditor })))
const MarkdownPreview = lazy(() => import('./FileEditor').then((module) => ({ default: module.MarkdownPreview })))

const stateLabels: Record<GitFileState, string> = {
  modified: 'M', added: 'A', deleted: 'D', untracked: '?', renamed: 'R', conflicted: '!', staged: 'S',
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function DiffView({ diff }: { diff: string }) {
  if (!diff) return <div className="file-empty">No textual changes to display.</div>
  return (
    <pre className="diff-view" aria-label="Git diff">
      {diff.split('\n').map((line, index) => {
        const kind = line.startsWith('+++') || line.startsWith('---')
          ? 'header'
          : line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : line.startsWith('@@') ? 'hunk' : 'context'
        return <span className={`diff-line diff-line--${kind}`} key={`${index}-${line.slice(0, 12)}`}>{line || ' '}{'\n'}</span>
      })}
    </pre>
  )
}

export function FileBrowser({ workspaceRevision, editable, onChatContextChange }: {
  workspaceRevision: number
  editable: boolean
  onChatContextChange: (context?: FileChatContext) => void
}) {
  const files = useFiles(workspaceRevision, editable)
  const memory = useMemoryBank()
  const [createKind, setCreateKind] = useState<'file' | 'folder' | null>(null)
  const [createParentDir, setCreateParentDir] = useState<string | undefined>(undefined)
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null)
  const dragDepthRef = useRef(0)
  const uploadInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const browserRef = useRef<HTMLDivElement>(null)
  const [newName, setNewName] = useState('')
  const [memoryDraft, setMemoryDraft] = useState('')
  const [memoryMode, setMemoryMode] = useState<'rendered' | 'source' | 'edit'>('rendered')
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('foci.files.sidebarWidth'))
      return Number.isFinite(saved) && saved >= 180 && saved <= 620 ? saved : 280
    } catch {
      return 280
    }
  })
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('foci.files.sidebarCollapsed') === 'true'
    } catch {
      return false
    }
  })
  const [resizing, setResizing] = useState(false)

  useEffect(() => {
    try {
      window.localStorage.setItem('foci.files.sidebarWidth', String(sidebarWidth))
    } catch {}
  }, [sidebarWidth])

  useEffect(() => {
    try {
      window.localStorage.setItem('foci.files.sidebarCollapsed', String(sidebarCollapsed))
    } catch {}
  }, [sidebarCollapsed])

  function startResize(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    setResizing(true)

    const onMove = (moveEvent: PointerEvent) => {
      const rect = browserRef.current?.getBoundingClientRect()
      if (!rect) return
      const next = moveEvent.clientX - rect.left
      if (next < 110) {
        setSidebarCollapsed(true)
        return
      }
      const maxWidth = Math.max(260, Math.min(620, rect.width - 260))
      const clamped = Math.round(Math.max(180, Math.min(maxWidth, next)))
      setSidebarCollapsed(false)
      setSidebarWidth(clamped)
    }

    const onUp = () => {
      setResizing(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const hasExpandedDirs = Object.values(files.expandedDirs).some(Boolean)
  const visibleBreadcrumbs = files.breadcrumbs.length > 3
    ? [
        files.breadcrumbs[0],
        { label: '…', path: files.breadcrumbs[files.breadcrumbs.length - 3].path, isEllipsis: true },
        ...files.breadcrumbs.slice(-2),
      ]
    : files.breadcrumbs
  const fullBreadcrumbPath = files.breadcrumbs.map((b) => b.label).join(' / ')

  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setContextMenu(null) }
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [contextMenu])

  function openCreateForm(kind: 'file' | 'folder', parentDir?: string) {
    setCreateKind(kind)
    setCreateParentDir(parentDir)
    setNewName('')
    setRenamingPath(null)
    setContextMenu(null)
  }

  function startRename(entry: FileEntry) {
    setRenamingPath(entry.path)
    setRenameDraft(entry.name)
    setCreateKind(null)
    setContextMenu(null)
  }

  async function submitRename(event: FormEvent) {
    event.preventDefault()
    if (!renamingPath) return
    const next = renameDraft.trim()
    if (!next) return
    if (await files.renameEntry(renamingPath, next)) {
      setRenamingPath(null)
      setRenameDraft('')
    }
  }

  async function confirmDelete(entry: FileEntry) {
    setContextMenu(null)
    const promptText = entry.type === 'directory'
      ? `Delete folder "${entry.path}" and all files inside it? This cannot be undone.`
      : `Delete file "${entry.path}"? This cannot be undone.`
    if (!window.confirm(promptText)) return
    await files.deleteEntry(entry.path, entry.type)
  }

  function isFileDrag(event: React.DragEvent): boolean {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  function handleNavDragEnter(event: React.DragEvent) {
    if (!editable || !isFileDrag(event)) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  function handleNavDragOver(event: React.DragEvent) {
    if (!editable || !isFileDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function handleNavDragLeave(event: React.DragEvent) {
    if (!editable || !isFileDrag(event)) return
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) {
      setDragActive(false)
      setDropTargetDir(null)
    }
  }

  async function handleNavDrop(event: React.DragEvent, targetDir?: string) {
    if (!editable || !isFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setDragActive(false)
    setDropTargetDir(null)
    const dropped = event.dataTransfer.files
    if (!dropped?.length) return
    const destination = targetDir !== undefined ? targetDir : (files.path || 'uploaded')
    await files.uploadFiles(dropped, destination)
  }

  function renderTreeNodes(dirPath: string, depth: number): ReactNode {
    const items: FileEntry[] = files.treeEntries[dirPath] ?? []
    if (!items.length) {
      if (files.loadingDirs[dirPath]) {
        return <div className="file-tree-status" style={{ paddingLeft: `${12 + depth * 14}px` }}>Loading…</div>
      }
      if (depth > 0) {
        return <div className="file-tree-status" style={{ paddingLeft: `${12 + depth * 14}px` }}>Empty folder</div>
      }
      return null
    }
    return items.map((entry) => {
      const isDir = entry.type === 'directory'
      const isExpanded = isDir && Boolean(files.expandedDirs[entry.path])
      const isLoadingDir = isDir && Boolean(files.loadingDirs[entry.path])
      const isSelected = !memory.activeTier && (isDir ? files.path === entry.path : files.selectedPath === entry.path)
      const isRenaming = renamingPath === entry.path
      const isDropTarget = isDir && dropTargetDir === entry.path

      return (
        <div className="file-tree-node" key={entry.path}>
          {isRenaming ? (
            <form
              className="file-rename-form"
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              onSubmit={submitRename}
            >
              <input
                autoFocus
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setRenamingPath(null)
                    setRenameDraft('')
                  }
                }}
                onBlur={() => {
                  setRenamingPath(null)
                  setRenameDraft('')
                }}
                aria-label={`Rename ${entry.name}`}
              />
            </form>
          ) : (
            <div
              className={`file-row-wrap ${isSelected ? 'is-selected' : ''} ${isDropTarget ? 'is-drop-target' : ''}`}
              onContextMenu={(event) => {
                if (!editable) return
                event.preventDefault()
                event.stopPropagation()
                setContextMenu({ x: event.clientX, y: event.clientY, entry })
              }}
              onDragOver={isDir && editable ? (event) => {
                if (!isFileDrag(event)) return
                event.preventDefault()
                event.stopPropagation()
                event.dataTransfer.dropEffect = 'copy'
                if (dropTargetDir !== entry.path) setDropTargetDir(entry.path)
              } : undefined}
              onDragLeave={isDir && editable ? (event) => {
                if (dropTargetDir === entry.path && !event.currentTarget.contains(event.relatedTarget as Node)) {
                  setDropTargetDir(null)
                }
              } : undefined}
              onDrop={isDir && editable ? (event) => { void handleNavDrop(event, entry.path) } : undefined}
            >
              <button
                className={`file-row ${isSelected ? 'is-selected' : ''} ${isDir ? 'file-row--directory' : ''}`}
                type="button"
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                title={entry.path}
                onClick={() => handleSelectProjectFile(entry)}
              >
                <span className={`file-row__icon file-row__icon--${entry.type}`}>
                  {isDir ? (isLoadingDir ? '…' : isExpanded ? '▾' : '▸') : '·'}
                </span>
                <span className="file-row__name">{entry.name}</span>
                {entry.gitState && <span className={`git-badge git-badge--${entry.gitState}`}>{stateLabels[entry.gitState]}</span>}
                {!isDir && <span className="file-row__size">{formatBytes(entry.size)}</span>}
              </button>
              {editable && (
                <div className="file-row-actions">
                  {isDir && (
                    <button
                      type="button"
                      className="file-row-action"
                      title={`New file in ${entry.name}`}
                      onClick={(event) => { event.stopPropagation(); openCreateForm('file', entry.path) }}
                    >
                      +
                    </button>
                  )}
                  <button
                    type="button"
                    className="file-row-action"
                    title={`Rename ${entry.name}`}
                    onClick={(event) => { event.stopPropagation(); startRename(entry) }}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="file-row-action file-row-action--danger"
                    title={`Delete ${entry.name}`}
                    onClick={(event) => { event.stopPropagation(); void confirmDelete(entry) }}
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          )}
          {isExpanded && (
            <div className="file-tree-children" role="group">
              {renderTreeNodes(entry.path, depth + 1)}
            </div>
          )}
        </div>
      )
    })
  }
  const selectedChange = files.gitStatus?.entries.find((entry) => entry.path === files.selectedPath)
  const changeCount = files.gitStatus?.entries.length ?? 0
  const isMarkdown = files.preview?.language === 'markdown'
  const isPdf = files.selectedPath?.toLowerCase().endsWith('.pdf') === true
  const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif'])
  const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.aac', '.flac'])
  const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.mov'])
  const ext = files.selectedPath ? files.selectedPath.slice(files.selectedPath.lastIndexOf('.')).toLowerCase() : ''
  const isImage = IMAGE_EXTENSIONS.has(ext)
  const isAudio = AUDIO_EXTENSIONS.has(ext)
  const isVideo = VIDEO_EXTENSIONS.has(ext)
  const isMedia = isAudio || isVideo

  useEffect(() => {
    onChatContextChange(!memory.activeTier && files.selectedPath ? { path: files.selectedPath } : undefined)
  }, [files.selectedPath, files.mode, memory.activeTier, onChatContextChange])

  function handleEditorContext(context: EditorSelectionContext) {
    if (memory.activeTier || !files.selectedPath) return
    onChatContextChange({ path: files.selectedPath, ...context })
  }

  async function submitCreate(event: FormEvent) {
    event.preventDefault()
    const name = newName.trim()
    if (!name || !createKind) return
    const ok = createKind === 'folder'
      ? await files.createFolder(name, createParentDir)
      : await files.createFile(name, createParentDir)
    if (ok) {
      setNewName('')
      setCreateKind(null)
      setCreateParentDir(undefined)
    }
  }

  async function handleOpenMemoryTier(type: 'user' | 'global' | 'project') {
    const data = await memory.loadTier(type)
    if (data) {
      setMemoryDraft(data.content || '')
      setMemoryMode('edit')
    }
  }

  async function handleSaveMemory() {
    if (!memory.activeTier) return
    const ok = await memory.saveTier(memory.activeTier, memoryDraft)
    if (ok) {
      setMemoryMode('rendered')
    }
  }

  function handleSelectProjectFile(entryOrPath: any) {
    memory.clearActiveTier()
    if (typeof entryOrPath === 'string') {
      files.selectChangedFile(entryOrPath)
    } else {
      files.openEntry(entryOrPath)
    }
  }

  return (
    <Panel
      eyebrow="Project workspace"
      title="Files, Editor & Memory Bank"
      action={
        <div className="file-panel-actions">
          {editable && !memory.activeTier && <button className="button button--quiet" type="button" onClick={() => createKind === 'file' ? setCreateKind(null) : openCreateForm('file')}>＋ New file</button>}
          {editable && !memory.activeTier && <button className="button button--quiet" type="button" onClick={() => createKind === 'folder' ? setCreateKind(null) : openCreateForm('folder')}>📁 New folder</button>}
          {editable && !memory.activeTier && <>
            <input ref={cameraInput} className="sr-only" type="file" accept="image/*" capture="environment" onChange={(event) => { if (event.target.files) void files.uploadFiles(event.target.files); event.target.value = '' }} />
            <input ref={uploadInput} className="sr-only" type="file" multiple accept="*/*" onChange={(event) => { if (event.target.files) void files.uploadFiles(event.target.files); event.target.value = '' }} />
            <button className="button button--quiet" type="button" disabled={files.uploading} onClick={() => cameraInput.current?.click()} title="Capture a photo with your device camera">📷 Snap photo</button>
            <button className="button button--quiet" type="button" disabled={files.uploading} onClick={() => uploadInput.current?.click()}>{files.uploading ? 'Uploading…' : '⇧ Upload files'}</button>
          </>}
          <button className="button button--quiet" type="button" onClick={() => { if (memory.activeTier) { void handleOpenMemoryTier(memory.activeTier) } else { files.refresh() } }}>↻ Refresh</button>
        </div>
      }
      fullWidth
    >
      <div className="panel__body">
        <div className="metrics">
          <div className="metric"><b>{files.gitStatus?.branch ?? '—'}</b><span>Git branch</span></div>
          <div className="metric"><b>{changeCount}</b><span>Changed files</span></div>
          <div className="metric"><b>{files.gitStatus?.clean ? 'clean' : files.gitStatus?.commit ?? '—'}</b><span>Working tree</span></div>
        </div>
        {!editable && <div className="file-capability-note">Read-only Files · enable the <code>files-editor</code> add-on to create or edit project files.</div>}
        {files.error && <div className="connection-banner">{files.error}</div>}

        <div className="file-browser-container">
          <div
            ref={browserRef}
            className={`file-browser ${sidebarCollapsed ? 'file-browser--collapsed' : ''} ${resizing ? 'file-browser--resizing' : ''}`}
            style={{ '--file-sidebar-width': `${sidebarWidth}px` } as CSSProperties}
          >
            <section
              className={`file-navigation ${dragActive ? 'file-navigation--drag-active' : ''}`}
              aria-label="Project files"
              aria-hidden={sidebarCollapsed}
              onDragEnter={handleNavDragEnter}
              onDragOver={handleNavDragOver}
              onDragLeave={handleNavDragLeave}
              onDrop={(event) => { void handleNavDrop(event) }}
            >
              {dragActive && (
                <div className="file-drop-banner">
                  ⇧ Drop files to upload to <strong>{dropTargetDir ?? (files.path || 'uploaded')}/</strong>
                </div>
              )}
              {/* 🧠 Dedicated 3-Tier Memory Bank Bar */}
              <div style={{ background: 'var(--panel-2)', padding: '10px', borderRadius: '8px', marginBottom: '12px', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                  <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>🧠 Memory Bank</span>
                  {memory.activeTier && <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>Active in Editor</span>}
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="button"
                    onClick={() => handleOpenMemoryTier('user')}
                    title="User Profile (USER.md) - Facts about you (Name, Goals). AI asks permission before editing."
                    style={{
                      fontSize: '11px',
                      padding: '4px 8px',
                      background: memory.activeTier === 'user' ? 'var(--accent)' : 'var(--bg)',
                      color: memory.activeTier === 'user' ? '#fff' : 'var(--text)',
                      border: '1px solid var(--border)',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    👤 USER.md
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => handleOpenMemoryTier('global')}
                    title="Global Memory (MEMORY.md) - Cross-project communication rules and habits (Answer first, walk through steps)."
                    style={{
                      fontSize: '11px',
                      padding: '4px 8px',
                      background: memory.activeTier === 'global' ? 'var(--accent)' : 'var(--bg)',
                      color: memory.activeTier === 'global' ? '#fff' : 'var(--text)',
                      border: '1px solid var(--border)',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    🌐 Global MEMORY.md
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => handleOpenMemoryTier('project')}
                    title="Project Memory (MEMORY.md) - Living technical architecture blueprint for this specific workspace."
                    style={{
                      fontSize: '11px',
                      padding: '4px 8px',
                      background: memory.activeTier === 'project' ? 'var(--accent)' : 'var(--bg)',
                      color: memory.activeTier === 'project' ? '#fff' : 'var(--text)',
                      border: '1px solid var(--border)',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontWeight: 600,
                    }}
                  >
                    📁 Project MEMORY.md
                  </button>
                </div>
              </div>

              {/* 📤 Mobile & Device Quick Upload Bar */}
              {editable && !memory.activeTier && (
                <div style={{
                  background: files.uploading ? 'rgba(99, 230, 190, 0.12)' : 'var(--panel-2)',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  marginBottom: '10px',
                  border: `1px solid ${files.uploading ? 'var(--accent, #63e6be)' : 'var(--border)'}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                  transition: 'all 0.2s ease',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--text)' }}>
                    <span>{files.uploading ? '⏳' : '📤'}</span>
                    <span style={{ fontWeight: 500 }}>
                      {files.uploading ? 'Uploading to /uploaded…' : 'Upload from phone or PC'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="button button--quiet"
                      onClick={() => cameraInput.current?.click()}
                      disabled={files.uploading}
                      style={{ padding: '3px 8px', fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      title="Take a photo with your device camera"
                    >
                      📷 Camera
                    </button>
                    <button
                      type="button"
                      className="button button--primary"
                      onClick={() => uploadInput.current?.click()}
                      disabled={files.uploading}
                      style={{ padding: '3px 10px', fontSize: '11px', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}
                      title="Select files, photos or screenshots from device"
                    >
                      ⇧ Files
                    </button>
                  </div>
                </div>
              )}

              <label className="file-search">
                <span className="sr-only">Search project files</span>
                <input value={files.query} onChange={(event) => files.setQuery(event.target.value)} placeholder="Search project files…" />
              </label>
              {createKind && (
                <form className="new-file-form" onSubmit={submitCreate}>
                  <span>New {createKind} in <strong>{(createParentDir !== undefined ? createParentDir : files.path) || 'project root'}</strong></span>
                  <input
                    autoFocus
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder={createKind === 'folder' ? 'components' : 'notes.md'}
                    pattern="[^/\\]+"
                    title={`Enter a ${createKind} name, not a path`}
                  />
                  <div>
                    <button className="button button--primary" type="submit" disabled={!newName.trim() || files.saving}>Create</button>
                    <button className="button button--quiet" type="button" onClick={() => { setCreateKind(null); setCreateParentDir(undefined); setNewName('') }}>Cancel</button>
                  </div>
                </form>
              )}
              <div className="file-breadcrumbs-bar">
                <nav className="file-breadcrumbs" aria-label="File path" title={fullBreadcrumbPath}>
                  {visibleBreadcrumbs.map((crumb, index) => (
                    <span className="file-breadcrumbs__segment" key={`${crumb.path || 'root'}-${index}`}>
                      {index > 0 && <span className="file-breadcrumbs__sep">/</span>}
                      <button
                        type="button"
                        title={crumb.path || 'project root'}
                        onClick={() => { memory.clearActiveTier(); files.setPath(crumb.path) }}
                      >
                        {crumb.label}
                      </button>
                    </span>
                  ))}
                </nav>
                <div className="file-breadcrumbs-actions">
                  {hasExpandedDirs && (
                    <button
                      type="button"
                      className="file-icon-btn"
                      title="Collapse all folders"
                      onClick={files.collapseAllDirs}
                    >
                      ⊟
                    </button>
                  )}
                  <button
                    type="button"
                    className="file-icon-btn file-sidebar-toggle-desktop"
                    title="Hide file tree"
                    onClick={() => setSidebarCollapsed(true)}
                  >
                    ‹
                  </button>
                </div>
              </div>

              <div className="file-list" role="tree" aria-label="Workspace file tree">
                {files.query.trim().length >= 2 ? (
                  <>
                    {files.searchResults.length === 0 && <div className="file-empty">No matching files yet.</div>}
                    {files.searchResults.map((result) => (
                      <button className="search-result" type="button" key={result.path} onClick={() => { memory.clearActiveTier(); files.selectSearchResult(result) }}>
                        <strong>{result.name}</strong><span>{result.path}</span>
                        {result.matches[0] && <em>Line {result.matches[0].line}: {result.matches[0].text}</em>}
                      </button>
                    ))}
                  </>
                ) : (
                  <>
                    {files.loading && !files.treeEntries[''] && <div className="file-empty">Loading files…</div>}
                    {renderTreeNodes('', 0)}
                  </>
                )}
              </div>
            </section>

            <div
              className="file-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize file tree"
              title="Drag to resize file tree (double-click to reset, drag left to collapse)"
              onPointerDown={startResize}
              onDoubleClick={() => {
                setSidebarCollapsed(false)
                setSidebarWidth(280)
              }}
            />

            <section className="file-preview-pane" aria-label="File preview">
              {/* Memory Bank Mode Header */}
              {memory.activeTier && memory.memoryData ? (
                <>
                  <header className="file-preview-head">
                    {sidebarCollapsed && (
                      <button
                        type="button"
                        className="button button--quiet file-expand-sidebar-btn"
                        title="Show file tree"
                        onClick={() => setSidebarCollapsed(false)}
                      >
                        ☰ Files
                      </button>
                    )}
                    <div className="file-preview-head__title">
                      <span className="eyebrow" style={{ color: 'var(--accent)' }}>🧠 Memory Bank · {memory.memoryData.badge}</span>
                      <h2 title={memory.memoryData.path}>{memory.memoryData.title}</h2>
                      <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--text-muted)' }}>{memory.memoryData.description} <em>({memory.memoryData.rule})</em></p>
                    </div>
                    <div className="file-mode-toggle">
                      <button className={memoryMode === 'rendered' ? 'is-active' : ''} type="button" onClick={() => setMemoryMode('rendered')}>Rendered</button>
                      <button className={memoryMode === 'source' ? 'is-active' : ''} type="button" onClick={() => setMemoryMode('source')}>Source</button>
                      {editable && <button className={memoryMode === 'edit' ? 'is-active' : ''} type="button" onClick={() => setMemoryMode('edit')}>Edit</button>}
                    </div>
                  </header>
                  {memoryMode === 'edit' && (
                    <div className="file-edit-toolbar">
                      <span>{memory.saveSuccess ? '✓ Memory saved successfully!' : 'Editing Memory markdown'}</span>
                      <div>
                        <button className="button button--quiet" type="button" disabled={memory.saving} onClick={() => setMemoryMode('rendered')}>Cancel</button>
                        <button className="button button--primary" type="button" disabled={memory.saving} onClick={handleSaveMemory}>{memory.saving ? 'Saving…' : 'Save Memory'}</button>
                      </div>
                    </div>
                  )}
                  <Suspense fallback={<div className="file-empty file-empty--large">Loading memory presentation…</div>}>
                    {memoryMode === 'rendered' && <MarkdownPreview content={memoryDraft || '# Empty Memory\n\nNo content saved yet.'} />}
                    {memoryMode === 'source' && <SourceEditor content={memoryDraft} language="markdown" editable={false} />}
                    {memoryMode === 'edit' && <SourceEditor content={memoryDraft} language="markdown" editable onChange={setMemoryDraft} />}
                  </Suspense>
                </>
              ) : (
                /* Standard Project File Mode */
                <>
                  <header className="file-preview-head">
                    {sidebarCollapsed && (
                      <button
                        type="button"
                        className="button button--quiet file-expand-sidebar-btn"
                        title="Show file tree"
                        onClick={() => setSidebarCollapsed(false)}
                      >
                        ☰ Files
                      </button>
                    )}
                    <div className="file-preview-head__title">
                      <span className="eyebrow">{files.mode === 'diff' ? 'Git diff' : isPdf ? 'PDF preview' : isImage ? 'Image viewer' : isVideo ? 'Video player' : isAudio ? 'Audio player' : files.mode === 'edit' ? 'File editor' : files.mode === 'rendered' ? 'Rendered Markdown' : 'Source'}</span>
                      <h2 title={files.selectedPath}>{files.selectedPath ?? 'Select a file or choose a Memory tier'}</h2>
                    </div>
                    {files.selectedPath && (
                      <div className="file-mode-toggle">
                        {isMarkdown && <button className={files.mode === 'rendered' ? 'is-active' : ''} type="button" onClick={() => files.setMode('rendered')}>Rendered</button>}
                        {!isImage && !isMedia && <button className={files.mode === 'source' ? 'is-active' : ''} type="button" onClick={() => files.setMode('source')}>{isPdf ? 'Preview' : 'Source'}</button>}
                        {isImage && <button className={files.mode === 'source' ? 'is-active' : ''} type="button" onClick={() => files.setMode('source')}>Image</button>}
                        {isMedia && <button className={files.mode === 'source' ? 'is-active' : ''} type="button" onClick={() => files.setMode('source')}>{isVideo ? 'Video' : 'Audio'}</button>}
                        {editable && !isPdf && !isImage && !isMedia && <button className={files.mode === 'edit' ? 'is-active' : ''} type="button" disabled={!files.canEdit} title={!files.canEdit ? 'Only complete text files up to 1 MB can be edited' : undefined} onClick={() => files.setMode('edit')}>Edit</button>}
                        <button className={files.mode === 'diff' ? 'is-active' : ''} type="button" onClick={() => files.setMode('diff')}>Diff</button>
                      </div>
                    )}
                  </header>
                  {files.mode === 'edit' && (
                    <div className="file-edit-toolbar">
                      <span>{files.dirty ? 'Unsaved changes' : files.notice || 'No unsaved changes'}</span>
                      <div><button className="button button--quiet" type="button" disabled={files.saving} onClick={() => files.setMode(isMarkdown ? 'rendered' : 'source')}>Cancel</button><button className="button button--primary" type="button" disabled={!files.dirty || files.saving} onClick={files.save}>{files.saving ? 'Saving…' : 'Save'}</button></div>
                    </div>
                  )}
                  {!files.selectedPath && <div className="file-empty file-empty--large">Choose a project file to inspect, or click one of the 🧠 Memory Bank buttons above.</div>}
                  {files.selectedPath && files.mode !== 'diff' && (
                    isPdf && files.preview ? (
                      <iframe key={`${files.selectedPath}-${files.preview.modifiedAt}-${workspaceRevision}`} className="pdf-viewer" title={`PDF preview: ${files.preview.name}`} src={`/api/files/pdf?path=${encodeURIComponent(files.selectedPath)}`} />
                    ) : isImage ? (
                      <ImageViewer
                        path={files.selectedPath}
                        name={files.selectedPath.split('/').at(-1) || 'image'}
                        size={files.preview?.size}
                        previewContent={files.preview?.content}
                        onSendToChat={(imgPath) => {
                          onChatContextChange({ path: imgPath })
                        }}
                      />
                    ) : isMedia ? (
                      <MediaViewer
                        path={files.selectedPath}
                        name={files.selectedPath.split('/').at(-1) || 'media'}
                        kind={isVideo ? 'video' : 'audio'}
                        size={files.preview?.size}
                        onSendToChat={(mediaPath) => {
                          onChatContextChange({ path: mediaPath })
                        }}
                      />
                    ) : files.preview ? (
                      files.preview.binary ? (
                        <div className="file-empty file-empty--large">Binary file · {formatBytes(files.preview.size)} · preview unavailable</div>
                      ) : (
                        <>
                          {files.preview.truncated && <div className="file-warning">Preview limited to the first 1 MB. Large files are read-only.</div>}
                          <Suspense fallback={<div className="file-empty file-empty--large">Loading file presentation…</div>}>
                            {files.mode === 'rendered' && files.preview.content !== null && <MarkdownPreview content={files.preview.content} />}
                            {files.mode === 'source' && files.preview.content !== null && <SourceEditor content={files.preview.content} language={files.preview.language} editable={false} onSelectionChange={handleEditorContext} />}
                            {files.mode === 'edit' && <SourceEditor content={files.draft} language={files.preview.language} editable onChange={files.setDraft} onSelectionChange={handleEditorContext} />}
                          </Suspense>
                        </>
                      )
                    ) : (
                      <div className="file-empty file-empty--large">Loading file presentation…</div>
                    )
                  )}
                  {files.selectedPath && files.mode === 'diff' && <>
                    {files.diffTruncated && <div className="file-warning">Diff limited to the first 2 MB.</div>}
                    <DiffView diff={files.diff} />
                  </>}
                </>
              )}
            </section>
          </div>

          <aside className="changes-pane changes-pane--bottom" aria-label="Changed files">
            <header className="changes-pane__header">
              <div><span className="eyebrow">Git working tree</span><h2>Changed Files ({changeCount})</h2></div>
              {selectedChange && <div className="change-summary"><Chip tone={selectedChange.state === 'conflicted' ? 'warning' : 'neutral'}>{selectedChange.state}</Chip></div>}
            </header>
            {!files.gitStatus?.available && <div className="file-empty">Git is not available.</div>}
            {files.gitStatus?.clean && <div className="file-empty">No changes since the baseline.</div>}
            <div className="changes-list changes-list--horizontal">
              {files.gitStatus?.entries.map((entry) => (
                <button className={`change-row ${files.selectedPath === entry.path && files.mode === 'diff' ? 'is-selected' : ''}`} type="button" key={`${entry.path}-${entry.state}`} onClick={() => files.selectChangedFile(entry.path)}>
                  <span className={`git-badge git-badge--${entry.state}`}>{stateLabels[entry.state]}</span>
                  <span><strong>{entry.path.split('/').at(-1)}</strong><em>{entry.path}</em></span>
                </button>
              ))}
            </div>
          </aside>
        </div>
      </div>
      {contextMenu && (
        <div
          className="file-context-menu"
          role="menu"
          style={{ left: `${Math.min(contextMenu.x, window.innerWidth - 190)}px`, top: `${Math.min(contextMenu.y, window.innerHeight - 170)}px` }}
          onClick={(event) => event.stopPropagation()}
        >
          {contextMenu.entry.type === 'directory' && (
            <>
              <button type="button" role="menuitem" onClick={() => openCreateForm('file', contextMenu.entry.path)}>＋ New file here</button>
              <button type="button" role="menuitem" onClick={() => openCreateForm('folder', contextMenu.entry.path)}>📁 New folder here</button>
            </>
          )}
          <button type="button" role="menuitem" onClick={() => startRename(contextMenu.entry)}>✎ Rename</button>
          <button type="button" role="menuitem" className="is-danger" onClick={() => void confirmDelete(contextMenu.entry)}>× Delete</button>
        </div>
      )}
    </Panel>
  )
}
