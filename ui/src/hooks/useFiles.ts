import { useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from '../api'

export type GitFileState = 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed' | 'conflicted' | 'staged'
export type FileMode = 'rendered' | 'source' | 'edit' | 'diff'

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size: number
  modifiedAt: string
  hidden: boolean
  gitState?: GitFileState
}

export interface FilePreview {
  path: string
  name: string
  size: number
  modifiedAt: string
  content: string | null
  binary: boolean
  truncated: boolean
  language: string
  revision: string | null
}

export interface FileSearchResult {
  path: string
  name: string
  matches: Array<{ line: number; text: string }>
  nameMatch: boolean
}

export interface GitStatusEntry {
  path: string
  index: string
  workingTree: string
  state: GitFileState
}

export interface GitStatus {
  available: boolean
  branch?: string
  commit?: string
  clean: boolean
  entries: GitStatusEntry[]
  counts: Record<GitFileState, number>
}

interface ListingResponse {
  path: string
  entries: FileEntry[]
  git: { available: boolean; clean: boolean; branch?: string; commit?: string }
}

interface FileWriteResult {
  created: boolean
  file: FilePreview
}

interface FileUploadResult {
  path: string
  name: string
  size: number
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await apiFetch(url, { signal })
  const body = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`)
  return body
}

async function mutateJson<T>(url: string, method: 'POST' | 'PUT', body: unknown): Promise<T> {
  const response = await apiFetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status})`)
  return result
}

export function useFiles(workspaceRevision: number, editingEnabled: boolean) {
  const [path, setPathState] = useState('')
  const [treeEntries, setTreeEntries] = useState<Record<string, FileEntry[]>>({})
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({})
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({})
  const [selectedPath, setSelectedPath] = useState<string>()
  const [preview, setPreview] = useState<FilePreview | null>(null)
  const [draft, setDraft] = useState('')
  const [diff, setDiff] = useState('')
  const [diffTruncated, setDiffTruncated] = useState(false)
  const [mode, setModeState] = useState<FileMode>('source')
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null)
  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<FileSearchResult[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refreshToken, setRefreshToken] = useState(0)
  const dirty = mode === 'edit' && preview?.content !== null && draft !== preview?.content
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const expandedDirsRef = useRef(expandedDirs)
  expandedDirsRef.current = expandedDirs
  const entries = treeEntries[path] ?? treeEntries[''] ?? []

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!dirty) return
      event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    const dirsToLoad = ['', ...Object.keys(expandedDirsRef.current).filter((dir) => expandedDirsRef.current[dir])]
    const uniqueDirs = [...new Set(dirsToLoad)]

    Promise.all([
      Promise.all(
        uniqueDirs.map(async (dir) => {
          try {
            const listing = await getJson<ListingResponse>(`/api/files?path=${encodeURIComponent(dir)}`, controller.signal)
            return [dir, listing.entries] as const
          } catch (err) {
            if ((err as Error).name === 'AbortError') throw err
            return [dir, null] as const
          }
        }),
      ),
      getJson<GitStatus>('/api/git/status', controller.signal),
    ]).then(([listings, status]) => {
      setTreeEntries((prev) => {
        const next = { ...prev }
        for (const [dir, list] of listings) {
          if (list !== null) next[dir] = list
        }
        return next
      })
      setGitStatus(status)
      setError('')
    }).catch((reason: unknown) => {
      if ((reason as Error).name !== 'AbortError') setError(reason instanceof Error ? reason.message : 'Unable to load files')
    }).finally(() => setLoading(false))
    return () => controller.abort()
  }, [refreshToken, workspaceRevision])

  async function loadDir(dirPath: string): Promise<void> {
    setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }))
    try {
      const listing = await getJson<ListingResponse>(`/api/files?path=${encodeURIComponent(dirPath)}`)
      setTreeEntries((prev) => ({ ...prev, [dirPath]: listing.entries }))
      setError('')
    } catch (reason: unknown) {
      setError(reason instanceof Error ? reason.message : 'Unable to load folder')
    } finally {
      setLoadingDirs((prev) => {
        const next = { ...prev }
        delete next[dirPath]
        return next
      })
    }
  }

  function expandAncestors(targetDirPath: string) {
    const segments = targetDirPath.split('/').filter(Boolean)
    if (!segments.length) return
    const ancestors: string[] = []
    for (let i = 0; i < segments.length; i++) {
      ancestors.push(segments.slice(0, i + 1).join('/'))
    }
    setExpandedDirs((prev) => {
      const next = { ...prev }
      for (const dir of ancestors) next[dir] = true
      return next
    })
    for (const dir of ancestors) {
      if (!treeEntries[dir]) void loadDir(dir)
    }
  }

  function toggleDir(dirPath: string) {
    setPathState(dirPath)
    const isCurrentlyExpanded = Boolean(expandedDirsRef.current[dirPath])
    if (isCurrentlyExpanded) {
      setExpandedDirs((prev) => {
        const next = { ...prev }
        delete next[dirPath]
        return next
      })
    } else {
      setExpandedDirs((prev) => ({ ...prev, [dirPath]: true }))
      void loadDir(dirPath)
    }
  }

  function collapseAllDirs() {
    setExpandedDirs({})
    setPathState('')
  }

  useEffect(() => {
    if (!selectedPath || mode === 'diff' || dirty) return
    const controller = new AbortController()
    getJson<FilePreview>(`/api/files/content?path=${encodeURIComponent(selectedPath)}`, controller.signal)
      .then((data) => {
        setPreview(data)
        setDraft(data.content ?? '')
        setError('')
        if (data.language === 'markdown' && mode === 'source') setModeState('rendered')
        if (data.language !== 'markdown' && mode === 'rendered') setModeState('source')
      })
      .catch((reason: unknown) => {
        if ((reason as Error).name !== 'AbortError') { setPreview(null); setError(reason instanceof Error ? reason.message : 'Unable to preview file') }
      })
    return () => controller.abort()
  }, [selectedPath, mode === 'diff', dirty, refreshToken, workspaceRevision])

  useEffect(() => {
    if (!selectedPath || mode !== 'diff') return
    const controller = new AbortController()
    getJson<{ diff: string; truncated: boolean }>(`/api/git/diff?path=${encodeURIComponent(selectedPath)}`, controller.signal)
      .then((data) => { setDiff(data.diff); setDiffTruncated(data.truncated); setError('') })
      .catch((reason: unknown) => {
        if ((reason as Error).name !== 'AbortError') { setDiff(''); setError(reason instanceof Error ? reason.message : 'Unable to load diff') }
      })
    return () => controller.abort()
  }, [selectedPath, mode, refreshToken, workspaceRevision])

  useEffect(() => {
    const needle = query.trim()
    if (needle.length < 2) {
      setSearchResults([])
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      getJson<{ results: FileSearchResult[] }>(`/api/files/search?q=${encodeURIComponent(needle)}`, controller.signal)
        .then((data) => { setSearchResults(data.results); setError('') })
        .catch((reason: unknown) => {
          if ((reason as Error).name !== 'AbortError') setError(reason instanceof Error ? reason.message : 'Search failed')
        })
    }, 300)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [query, workspaceRevision])

  const breadcrumbs = useMemo(() => {
    const segments = path.split('/').filter(Boolean)
    return [{ label: 'project', path: '' }, ...segments.map((segment, index) => ({ label: segment, path: segments.slice(0, index + 1).join('/') }))]
  }, [path])

  function allowDiscard(): boolean {
    return !dirty || window.confirm('Discard your unsaved changes?')
  }

  function setPath(nextPath: string) {
    if (!allowDiscard()) return
    setPathState(nextPath)
    if (nextPath) expandAncestors(nextPath)
  }

  function setMode(nextMode: FileMode) {
    if (mode === 'edit' && nextMode !== 'edit' && !allowDiscard()) return
    if (mode === 'edit' && nextMode !== 'edit') setDraft(preview?.content ?? '')
    setModeState(nextMode)
    setNotice('')
  }

  function openEntry(entry: FileEntry) {
    if (entry.type === 'directory') {
      toggleDir(entry.path)
      setQuery('')
      return
    }
    if (!allowDiscard()) return
    setPreview(null)
    setSelectedPath(entry.path)
    const parentDir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : ''
    setPathState(parentDir)
    setModeState('source')
  }

  function selectChangedFile(filePath: string) {
    if (!allowDiscard()) return
    setDiff('')
    setSelectedPath(filePath)
    const parentDir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : ''
    setPathState(parentDir)
    if (parentDir) expandAncestors(parentDir)
    setModeState('diff')
  }

  function selectSearchResult(result: FileSearchResult) {
    if (!allowDiscard()) return
    setPreview(null)
    setSelectedPath(result.path)
    const parentDir = result.path.includes('/') ? result.path.slice(0, result.path.lastIndexOf('/')) : ''
    setPathState(parentDir)
    if (parentDir) expandAncestors(parentDir)
    setModeState('source')
    setQuery('')
  }

  async function save() {
    if (!editingEnabled || !selectedPath || !preview?.revision) return
    setSaving(true)
    setNotice('')
    try {
      const result = await mutateJson<FileWriteResult>(`/api/files/content?path=${encodeURIComponent(selectedPath)}`, 'PUT', { content: draft, revision: preview.revision })
      // A save acknowledges the submitted revision. Keep any typing since submission.
      setPreview(current => current === preview ? result.file : current)
      setNotice('Saved')
      setError('')
      setRefreshToken((value) => value + 1)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save file')
    } finally {
      setSaving(false)
    }
  }

  async function uploadFiles(selected: FileList | File[], targetDir?: string) {
    if (!editingEnabled || !allowDiscard()) return false
    const uploadList = Array.from(selected)
    if (!uploadList.length) return false
    setUploading(true)
    setNotice('')
    const destination = targetDir !== undefined ? targetDir : 'uploaded'
    try {
      let lastPath = ''
      for (const file of uploadList) {
        if (file.size > 25 * 1024 * 1024) throw new Error(`${file.name} exceeds the 25 MB upload limit`)
        const headers: Record<string, string> = {
          'content-type': 'application/octet-stream',
          'x-file-name': encodeURIComponent(file.name),
        }
        if (targetDir !== undefined) {
          headers['x-target-dir'] = encodeURIComponent(targetDir)
        }
        const response = await apiFetch('/api/files/upload', {
          method: 'POST',
          headers,
          body: file,
        })
        const result = await response.json() as FileUploadResult & { error?: string }
        if (!response.ok) throw new Error(result.error ?? `Unable to upload ${file.name}`)
        lastPath = result.path
      }
      if (!dirtyRef.current) {
        setPathState(destination)
        if (destination) expandAncestors(destination)
        setSelectedPath(lastPath)
        setPreview(null)
        setModeState('source')
      }
      const destLabel = destination ? `${destination}/` : 'project root'
      setError('')
      setNotice(`${uploadList.length} file${uploadList.length === 1 ? '' : 's'} uploaded to ${destLabel}${dirtyRef.current ? '; your unsaved edit was left open' : ''}`)
      setRefreshToken((value) => value + 1)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to upload files')
      return false
    } finally {
      setUploading(false)
    }
  }

  async function createFile(name: string, parentDir?: string) {
    if (!editingEnabled || !allowDiscard()) return false
    const baseDir = parentDir !== undefined ? parentDir : path
    const filePath = baseDir ? `${baseDir}/${name}` : name
    setSaving(true)
    setNotice('')
    try {
      const result = await mutateJson<FileWriteResult>('/api/files', 'POST', { path: filePath, content: '' })
      if (baseDir) expandAncestors(baseDir)
      setSelectedPath(result.file.path)
      setPreview(result.file)
      setDraft('')
      setModeState('edit')
      setNotice('File created')
      setError('')
      setRefreshToken((value) => value + 1)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to create file')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function createFolder(name: string, parentDir?: string) {
    if (!editingEnabled) return false
    const baseDir = parentDir !== undefined ? parentDir : path
    const folderPath = baseDir ? `${baseDir}/${name}` : name
    setSaving(true)
    setNotice('')
    try {
      const result = await mutateJson<{ path: string; name: string }>('/api/files/mkdir', 'POST', { path: folderPath })
      expandAncestors(result.path)
      setPathState(result.path)
      setNotice(`Folder ${result.name} created`)
      setError('')
      setRefreshToken((value) => value + 1)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to create folder')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function renameEntry(fromPath: string, nextName: string) {
    if (!editingEnabled) return false
    const cleanName = nextName.trim()
    if (!cleanName || cleanName.includes('/') || cleanName.includes('\\')) {
      setError('Enter a valid name without slashes')
      return false
    }
    const parentDir = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/')) : ''
    const toPath = parentDir ? `${parentDir}/${cleanName}` : cleanName
    if (toPath === fromPath) return true
    if (selectedPath && (selectedPath === fromPath || selectedPath.startsWith(`${fromPath}/`)) && !allowDiscard()) {
      return false
    }
    setSaving(true)
    setNotice('')
    try {
      const result = await mutateJson<{ from: string; to: string; type: 'file' | 'directory' }>('/api/files/rename', 'POST', { from: fromPath, to: toPath })
      if (selectedPath === fromPath) {
        setSelectedPath(result.to)
      } else if (selectedPath && selectedPath.startsWith(`${fromPath}/`)) {
        setSelectedPath(`${result.to}${selectedPath.slice(fromPath.length)}`)
      }
      if (path === fromPath) {
        setPathState(result.to)
      } else if (path.startsWith(`${fromPath}/`)) {
        setPathState(`${result.to}${path.slice(fromPath.length)}`)
      }
      setExpandedDirs((prev) => {
        const next: Record<string, boolean> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (k === fromPath) next[result.to] = v
          else if (k.startsWith(`${fromPath}/`)) next[`${result.to}${k.slice(fromPath.length)}`] = v
          else next[k] = v
        }
        return next
      })
      setNotice(`Renamed to ${cleanName}`)
      setError('')
      setRefreshToken((value) => value + 1)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to rename')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function deleteEntry(targetPath: string, type: 'file' | 'directory') {
    if (!editingEnabled) return false
    if (selectedPath && (selectedPath === targetPath || selectedPath.startsWith(`${targetPath}/`)) && !allowDiscard()) {
      return false
    }
    setSaving(true)
    setNotice('')
    try {
      const response = await apiFetch(`/api/files?path=${encodeURIComponent(targetPath)}`, { method: 'DELETE' })
      const body = await response.json() as { error?: string }
      if (!response.ok) throw new Error(body.error ?? `Unable to delete ${type}`)
      if (selectedPath === targetPath || (selectedPath && selectedPath.startsWith(`${targetPath}/`))) {
        setSelectedPath(undefined)
        setPreview(null)
        setDraft('')
      }
      if (path === targetPath || path.startsWith(`${targetPath}/`)) {
        setPathState(targetPath.includes('/') ? targetPath.slice(0, targetPath.lastIndexOf('/')) : '')
      }
      setExpandedDirs((prev) => {
        const next: Record<string, boolean> = {}
        for (const [k, v] of Object.entries(prev)) {
          if (k !== targetPath && !k.startsWith(`${targetPath}/`)) next[k] = v
        }
        return next
      })
      setNotice(`Deleted ${targetPath}`)
      setError('')
      setRefreshToken((value) => value + 1)
      return true
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `Unable to delete ${type}`)
      return false
    } finally {
      setSaving(false)
    }
  }

  function refresh() {
    if (!allowDiscard()) return
    setRefreshToken((value) => value + 1)
    setNotice('')
  }

  return {
    path, setPath, entries, treeEntries, expandedDirs, loadingDirs, toggleDir, collapseAllDirs,
    selectedPath, preview, draft, setDraft, dirty, saving, uploading, diff, diffTruncated, mode, setMode, gitStatus,
    query, setQuery, searchResults, loading, error, notice, breadcrumbs, openEntry, selectChangedFile, selectSearchResult,
    editingEnabled, canEdit: editingEnabled && Boolean(preview?.revision) && !preview?.binary && !preview?.truncated,
    save, createFile, createFolder, renameEntry, deleteEntry, uploadFiles, refresh,
  }
}
