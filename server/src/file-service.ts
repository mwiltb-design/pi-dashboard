import { retryFileOperation } from './durable-file.js'
import { createHash, randomUUID } from 'node:crypto'
import { preserveWindowsAccess } from './windows-file-access.js'
import { createWriteStream } from 'node:fs'
import { chmod, link, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, relative, resolve, sep } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const MAX_PREVIEW_BYTES = 1024 * 1024
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const MAX_PDF_BYTES = 50 * 1024 * 1024
const MAX_SEARCH_FILE_BYTES = 256 * 1024
const MAX_SEARCH_FILES = 5_000
const MAX_SEARCH_RESULTS = 200
const MAX_HTML_DISCOVERY_ENTRIES = 20_000
const MAX_HTML_DISCOVERY_FILES = 5_000
const EXCLUDED_SEGMENTS = new Set(['.git', 'node_modules', 'dist', '.venv', 'venv', '__pycache__'])
const SENSITIVE_NAMES = new Set(['.env', 'auth.json', 'credentials.json', 'secrets.json'])

function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase()
  return SENSITIVE_NAMES.has(lower) || (lower.startsWith('.env.') && lower !== '.env.example') || (lower.startsWith('.pi-dashboard-') && lower.endsWith('.tmp')) || /\.(pem|key|p12|pfx)$/.test(lower)
}

export interface FileEntry {
  name: string
  path: string
  type: 'file' | 'directory'
  size: number
  modifiedAt: string
  hidden: boolean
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

export interface FileWriteResult {
  created: boolean
  file: FilePreview
}

export interface FileUploadResult {
  path: string
  name: string
  size: number
}

export interface FileSearchResult {
  path: string
  name: string
  matches: Array<{ line: number; text: string }>
  nameMatch: boolean
}

export class FileAccessError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

function slash(path: string): string {
  return path.split(sep).join('/')
}

function languageFor(path: string): string {
  const extension = path.includes('.') ? path.split('.').at(-1)?.toLowerCase() : ''
  const languages: Record<string, string> = {
    ts: 'typescript', tsx: 'tsx', js: 'javascript', jsx: 'jsx', json: 'json', css: 'css', html: 'html',
    md: 'markdown', yml: 'yaml', yaml: 'yaml', sh: 'shell', bash: 'shell', py: 'python', txt: 'text',
  }
  return languages[extension ?? ''] ?? 'text'
}

function contentRevision(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function isBinary(buffer: Buffer): boolean {
  if (buffer.includes(0)) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return false
  } catch {
    return true
  }
}

export class FileService {
  private readonly root: string
  private mutationChain = Promise.resolve()

  constructor(root: string) {
    this.root = resolve(root)
  }

  validateRelative(input = ''): string {
    if (typeof input !== 'string' || input.includes('\0')) throw new FileAccessError('Invalid path')
    const normalized = input.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
    if (normalized.startsWith('/') || normalized.split('/').some((segment) => segment === '..')) throw new FileAccessError('Path is outside the workspace', 403)
    const segments = normalized.split('/').filter(Boolean)
    if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment) || isSensitiveName(segment))) throw new FileAccessError('This path is not available in the dashboard', 403)
    return segments.join('/')
  }

  async list(path = ''): Promise<FileEntry[]> {
    const safePath = this.validateRelative(path)
    const absolute = await this.existingPath(safePath)
    const info = await stat(absolute)
    if (!info.isDirectory()) throw new FileAccessError('Path is not a directory')

    const entries = await readdir(absolute, { withFileTypes: true })
    const result: FileEntry[] = []
    for (const entry of entries) {
      if (EXCLUDED_SEGMENTS.has(entry.name) || isSensitiveName(entry.name) || entry.isSymbolicLink()) continue
      if (!entry.isFile() && !entry.isDirectory()) continue
      const entryPath = safePath ? `${safePath}/${entry.name}` : entry.name
      const entryInfo = await lstat(resolve(absolute, entry.name))
      result.push({
        name: entry.name,
        path: entryPath,
        type: entry.isDirectory() ? 'directory' : 'file',
        size: entry.isFile() ? entryInfo.size : 0,
        modifiedAt: entryInfo.mtime.toISOString(),
        hidden: entry.name.startsWith('.'),
      })
    }
    return result.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1)
  }

  async preview(path: string): Promise<FilePreview> {
    const safePath = this.validateRelative(path)
    if (!safePath) throw new FileAccessError('Select a file')
    const absolute = await this.existingPath(safePath)
    const info = await stat(absolute)
    if (!info.isFile()) throw new FileAccessError('Path is not a file')

    const handle = await open(absolute, 'r')
    const bytesToRead = Math.min(info.size, MAX_PREVIEW_BYTES + 1)
    const buffer = Buffer.alloc(bytesToRead)
    let bytesRead = 0
    try {
      bytesRead = (await handle.read(buffer, 0, bytesToRead, 0)).bytesRead
    } finally {
      await handle.close()
    }
    const sample = buffer.subarray(0, Math.min(bytesRead, MAX_PREVIEW_BYTES))
    const binary = isBinary(sample)
    const ext = extname(safePath).toLowerCase()
    const imageMimes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp',
      '.ico': 'image/x-icon',
      '.avif': 'image/avif',
    }
    const isImg = imageMimes[ext] !== undefined
    let content: string | null = null
    if (isImg && info.size <= 15 * 1024 * 1024) {
      const fullBuffer = await readFile(absolute)
      content = `data:${imageMimes[ext]};base64,${fullBuffer.toString('base64')}`
    } else if (!binary) {
      content = sample.toString('utf8')
    }

    return {
      path: safePath,
      name: basename(safePath),
      size: info.size,
      modifiedAt: info.mtime.toISOString(),
      content,
      binary,
      truncated: info.size > MAX_PREVIEW_BYTES,
      language: languageFor(safePath),
      revision: binary || info.size > MAX_PREVIEW_BYTES ? null : contentRevision(sample),
    }
  }

  async save(path: string, content: unknown, expectedRevision: unknown): Promise<FileWriteResult> {
    return this.mutate(async () => {
      const safePath = this.validateWriteInput(path, content)
      if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
        throw new FileAccessError('Refresh the file before saving it', 428)
      }
      const absolute = await this.existingPath(safePath)
      const info = await stat(absolute)
      if (!info.isFile()) throw new FileAccessError('Path is not a file')
      if (info.size > MAX_PREVIEW_BYTES) throw new FileAccessError('Files larger than 1 MB cannot be edited in the dashboard', 413)
      if (!(info.mode & 0o222)) throw new FileAccessError('File is read-only', 403)
      // A real write-intent open checks the caller's effective NTFS rights without truncation.
      const checkWritable = async () => {
        const handle = await open(absolute, 'r+')
        await handle.close()
      }
      await retryFileOperation(checkWritable)
      const current = await retryFileOperation(() => readFile(absolute))
      if (isBinary(current)) throw new FileAccessError('Binary files cannot be edited in the dashboard')
      if (contentRevision(current) !== expectedRevision) throw new FileAccessError('This file changed after you opened it. Refresh before saving.', 409)

      const temporary = resolve(dirname(absolute), `.pi-dashboard-${randomUUID()}.tmp`)
      const bytes = Buffer.from(content as string)
      let modifiedAt: string
      let replacing = false
      let owned = false
      try {
        const handle = await retryFileOperation(() => open(temporary, 'wx', 0o600))
        owned = true
        try {
          if (process.platform === 'win32') {
            await preserveWindowsAccess(absolute, temporary).catch(() => {
              throw new FileAccessError('Cannot preserve Windows file permissions. Original file unchanged.', 403)
            })
          }
          await handle.writeFile(bytes)
        } finally {
          await handle.close()
        }
        await retryFileOperation(() => chmod(temporary, info.mode))
        modifiedAt = (await retryFileOperation(() => stat(temporary))).mtime.toISOString()
        await retryFileOperation(async () => {
          replacing = false
          const latest = await checkWritable().then(() => readFile(absolute)).catch((error) => {
            if (error.code === 'ENOENT') throw new FileAccessError('File removed during save. Refresh before saving.', 409)
            throw error
          })
          if (contentRevision(latest) !== expectedRevision) {
            throw new FileAccessError('This file changed while it was being saved. Refresh and try again.', 409)
          }
          replacing = true
          await rename(temporary, absolute)
        }, process.platform === 'win32' ? 8 : 6)
      } catch (error) {
        if (owned) await retryFileOperation(() => unlink(temporary)).catch(() => undefined)
        if (replacing && process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
          throw new FileAccessError('Close other programs using this file or check its permissions, then retry.', 423)
        }
        throw error
      }
      // A later external edit must not become the revision of our own save.
      const binary = isBinary(bytes)
      return { created: false, file: {
        path: safePath, name: basename(safePath), size: bytes.length, modifiedAt,
        content: binary ? null : bytes.toString('utf8'), binary, truncated: false,
        language: languageFor(safePath), revision: binary ? null : contentRevision(bytes),
      } }
    }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new FileAccessError('Permission denied while saving file', 403)
      if (error.code === 'EBUSY') throw new FileAccessError('File is busy. Retry the save.', 423)
      throw error
    })
  }

  async create(path: string, content: unknown = ''): Promise<FileWriteResult> {
    return this.mutate(async () => {
      const safePath = this.validateWriteInput(path, content)
      const parentPath = dirname(safePath) === '.' ? '' : dirname(safePath)
      const parent = await this.existingPath(parentPath)
      if (!(await stat(parent)).isDirectory()) throw new FileAccessError('Parent path is not a directory')
      const absolute = resolve(parent, basename(safePath))
      const temporary = resolve(parent, `.pi-dashboard-${randomUUID()}.tmp`)
      try {
        await writeFile(temporary, content as string, { flag: 'wx' })
        await link(temporary, absolute)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileAccessError('A file with that name already exists', 409)
        throw error
      } finally {
        await unlink(temporary).catch(() => undefined)
      }
      return { created: true, file: await this.preview(safePath) }
    })
  }

  async createDirectory(path: string): Promise<{ path: string; name: string }> {
    return this.mutate(async () => {
      const safePath = this.validateRelative(path)
      if (!safePath) throw new FileAccessError('Choose a folder name')
      const name = basename(safePath)
      if (/[\x00-\x1f<>:"|?*]/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
        throw new FileAccessError('Invalid folder name')
      }
      const parentPath = dirname(safePath) === '.' ? '' : dirname(safePath)
      const parent = await this.existingPath(parentPath)
      if (!(await stat(parent)).isDirectory()) throw new FileAccessError('Parent path is not a directory')
      const absolute = resolve(parent, name)
      try {
        await mkdir(absolute)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileAccessError('A file or folder with that name already exists', 409)
        throw error
      }
      return { path: safePath, name }
    })
  }

  async renamePath(fromInput: string, toInput: string): Promise<{ from: string; to: string; type: 'file' | 'directory' }> {
    return this.mutate(async () => {
      const fromPath = this.validateRelative(fromInput)
      const toPath = this.validateRelative(toInput)
      if (!fromPath || !toPath) throw new FileAccessError('Both source and destination paths are required')
      if (fromPath === toPath) throw new FileAccessError('New name is the same as the current name')
      if (toPath.startsWith(`${fromPath}/`)) throw new FileAccessError('Cannot move a folder inside itself', 400)

      const newName = basename(toPath)
      if (/[\x00-\x1f<>:"|?*]/.test(newName) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(newName)) {
        throw new FileAccessError('Invalid name')
      }

      const sourceAbs = await this.existingPath(fromPath)
      const sourceInfo = await lstat(sourceAbs)
      if (sourceInfo.isSymbolicLink()) throw new FileAccessError('Symlinks cannot be renamed in the dashboard', 403)
      const kind: 'file' | 'directory' = sourceInfo.isDirectory() ? 'directory' : 'file'

      const toParentPath = dirname(toPath) === '.' ? '' : dirname(toPath)
      const toParentAbs = await this.existingPath(toParentPath)
      if (!(await stat(toParentAbs)).isDirectory()) throw new FileAccessError('Destination folder does not exist')

      const targetAbs = resolve(toParentAbs, newName)
      if (fromPath.toLowerCase() !== toPath.toLowerCase()) {
        try {
          await lstat(targetAbs)
          throw new FileAccessError('A file or folder with that name already exists', 409)
        } catch (error) {
          if (error instanceof FileAccessError) throw error
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }

      await rename(sourceAbs, targetAbs)
      return { from: fromPath, to: toPath, type: kind }
    })
  }

  async deletePath(pathInput: string): Promise<{ path: string; type: 'file' | 'directory' }> {
    return this.mutate(async () => {
      const safePath = this.validateRelative(pathInput)
      if (!safePath) throw new FileAccessError('Cannot delete the workspace root', 403)
      const absolute = await this.existingPath(safePath)
      const info = await lstat(absolute)
      if (info.isSymbolicLink()) throw new FileAccessError('Symlinks cannot be deleted in the dashboard', 403)
      const kind: 'file' | 'directory' = info.isDirectory() ? 'directory' : 'file'
      await rm(absolute, { recursive: true, force: false })
      return { path: safePath, type: kind }
    })
  }

  async upload(nameInput: string, input: Readable, targetDirInput?: string): Promise<FileUploadResult> {
    return this.mutate(async () => {
      const name = this.validateUploadName(nameInput)
      const targetDir = targetDirInput !== undefined ? this.validateRelative(targetDirInput) : 'uploaded'
      const canonicalRoot = await realpath(this.root)
      const uploadRoot = targetDir ? resolve(this.root, targetDir) : this.root
      if (targetDir === 'uploaded') {
        await mkdir(uploadRoot, { recursive: true })
      }
      const canonicalUploadRoot = await realpath(uploadRoot)
      if (canonicalUploadRoot !== canonicalRoot && !canonicalUploadRoot.startsWith(`${canonicalRoot}${sep}`)) {
        throw new FileAccessError('Upload folder is outside the workspace', 403)
      }
      if (!(await stat(canonicalUploadRoot)).isDirectory()) {
        throw new FileAccessError('Upload target is not a directory')
      }

      const extension = extname(name)
      const stem = name.slice(0, name.length - extension.length)
      let candidate = name
      let suffix = 2
      while (true) {
        try { await lstat(resolve(canonicalUploadRoot, candidate)); candidate = `${stem} (${suffix++})${extension}` }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') break; throw error }
      }

      const temporary = resolve(canonicalUploadRoot, `.pi-dashboard-${randomUUID()}.tmp`)
      const target = resolve(canonicalUploadRoot, candidate)
      let size = 0
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length
          if (size > MAX_UPLOAD_BYTES) { callback(new FileAccessError('Uploads are limited to 25 MB', 413)); return }
          callback(null, chunk)
        },
      })
      try {
        await pipeline(input, limiter, createWriteStream(temporary, { flags: 'wx' }))
        if (!size) throw new FileAccessError('Empty files cannot be uploaded')
        await link(temporary, target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileAccessError('A file with that name already exists', 409)
        throw error
      } finally {
        await unlink(temporary).catch(() => undefined)
      }
      return { path: targetDir ? `${targetDir}/${candidate}` : candidate, name: candidate, size }
    })
  }

  async pdf(path: string): Promise<Buffer> {
    const safePath = this.validateRelative(path)
    if (extname(safePath).toLowerCase() !== '.pdf') throw new FileAccessError('Only PDF files can use the PDF viewer', 415)
    const absolute = await this.existingPath(safePath)
    const info = await stat(absolute)
    if (!info.isFile()) throw new FileAccessError('Path is not a file')
    if (info.size > MAX_PDF_BYTES) throw new FileAccessError('PDF preview is limited to 50 MB', 413)
    const content = await readFile(absolute)
    if (content.length < 8 || content.subarray(0, 5).toString('ascii') !== '%PDF-') throw new FileAccessError('The selected file is not a valid PDF', 415)
    return content
  }

  async raw(path: string): Promise<{ buffer: Buffer; mimeType: string }> {
    const safePath = this.validateRelative(path)
    const ext = extname(safePath).toLowerCase()
    const mimeTypes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.svg': 'image/svg+xml',
      '.bmp': 'image/bmp',
      '.ico': 'image/x-icon',
      '.avif': 'image/avif',
      '.pdf': 'application/pdf',
    }
    const mimeType = mimeTypes[ext] ?? 'application/octet-stream'
    const absolute = await this.existingPath(safePath)
    const info = await stat(absolute)
    if (!info.isFile()) throw new FileAccessError('Path is not a file')
    if (info.size > 50 * 1024 * 1024) throw new FileAccessError('File preview limited to 50 MB', 413)
    const buffer = await readFile(absolute)
    return { buffer, mimeType }
  }

  async mediaMeta(path: string): Promise<{ safePath: string; absolute: string; size: number; mimeType: string }> {
    const safePath = this.validateRelative(path)
    const ext = extname(safePath).toLowerCase()
    const mediaMimeTypes: Record<string, string> = {
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.m4a': 'audio/mp4',
      '.ogg': 'audio/ogg',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.mp4': 'video/mp4',
      '.m4v': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
    }
    const mimeType = mediaMimeTypes[ext]
    if (!mimeType) throw new FileAccessError('Unsupported media format', 415)
    const absolute = await this.existingPath(safePath)
    const info = await stat(absolute)
    if (!info.isFile()) throw new FileAccessError('Path is not a file')
    return { safePath, absolute, size: info.size, mimeType }
  }

  async listHtmlFiles(): Promise<string[]> {
    const results: string[] = []
    const queue = [this.root]
    let visited = 0
    while (queue.length && visited < MAX_HTML_DISCOVERY_ENTRIES && results.length < MAX_HTML_DISCOVERY_FILES) {
      const directory = queue.shift()!
      let entries
      try { entries = await readdir(directory, { withFileTypes: true }) } catch {
        if (directory === this.root) throw new FileAccessError('Unable to discover HTML files in this workspace', 500)
        continue
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (++visited > MAX_HTML_DISCOVERY_ENTRIES) break
        if (EXCLUDED_SEGMENTS.has(entry.name) || isSensitiveName(entry.name) || entry.isSymbolicLink()) continue
        const path = resolve(directory, entry.name)
        if (entry.isDirectory()) { queue.push(path); continue }
        if (!entry.isFile() || !/\.html?$/i.test(entry.name)) continue
        try {
          const info = await lstat(path)
          if (info.isFile() && !info.isSymbolicLink()) results.push(slash(relative(this.root, path)))
        } catch { /* Ignore inaccessible entries individually. */ }
        if (results.length >= MAX_HTML_DISCOVERY_FILES) break
      }
    }
    return results
  }

  async search(query: string): Promise<FileSearchResult[]> {
    const needle = query.trim().toLocaleLowerCase()
    if (needle.length < 2) throw new FileAccessError('Search must contain at least two characters')
    if (needle.length > 100) throw new FileAccessError('Search is too long')

    const files = await this.walk(this.root)
    const results: FileSearchResult[] = []
    for (const absolute of files) {
      if (results.length >= MAX_SEARCH_RESULTS) break
      const path = slash(relative(this.root, absolute))
      const name = basename(path)
      const nameMatch = name.toLocaleLowerCase().includes(needle)
      const info = await stat(absolute)
      const matches: Array<{ line: number; text: string }> = []
      if (info.size <= MAX_SEARCH_FILE_BYTES) {
        const buffer = await readFile(absolute)
        if (!isBinary(buffer)) {
          const lines = buffer.toString('utf8').split('\n')
          for (let index = 0; index < lines.length && matches.length < 5; index += 1) {
            if (lines[index].toLocaleLowerCase().includes(needle)) matches.push({ line: index + 1, text: lines[index].trim().slice(0, 240) })
          }
        }
      }
      if (nameMatch || matches.length) results.push({ path, name, nameMatch, matches })
    }
    return results
  }

  private validateUploadName(input: string): string {
    if (typeof input !== 'string' || !input || input.includes('/') || input.includes('\\') || input.includes('\0') || input.includes(':')) throw new FileAccessError('Invalid upload filename')
    const name = basename(input).replace(/[\u0000-\u001f\u007f]/g, '').trim()
    if (!name || name === '.' || name === '..' || name.length > 180 || /[. ]$/.test(name)) throw new FileAccessError('Invalid upload filename')
    if (isSensitiveName(name)) throw new FileAccessError('Sensitive credential files cannot be uploaded', 403)
    const stem = name.split('.')[0].toUpperCase()
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) throw new FileAccessError('Reserved filenames are not supported')
    return name
  }

  private validateWriteInput(path: string, content: unknown): string {
    const safePath = this.validateRelative(path)
    if (!safePath) throw new FileAccessError('Choose a file name')
    if (typeof content !== 'string') throw new FileAccessError('File content must be text')
    if (Buffer.byteLength(content) > MAX_PREVIEW_BYTES) throw new FileAccessError('Files are limited to 1 MB in the dashboard', 413)
    return safePath
  }

  private async mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationChain.then(operation)
    this.mutationChain = result.then(() => undefined, () => undefined)
    return result
  }

  private async existingPath(path: string): Promise<string> {
    const candidate = resolve(this.root, path)
    if (candidate !== this.root && !candidate.startsWith(`${this.root}${sep}`)) throw new FileAccessError('Path is outside the workspace', 403)
    let canonical: string
    try {
      canonical = await realpath(candidate)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new FileAccessError('Path not found', 404)
      throw error
    }
    const canonicalRoot = await realpath(this.root)
    if (canonical !== canonicalRoot && !canonical.startsWith(`${canonicalRoot}${sep}`)) throw new FileAccessError('Path is outside the workspace', 403)
    return canonical
  }

  private async walk(directory: string, results: string[] = []): Promise<string[]> {
    if (results.length >= MAX_SEARCH_FILES) return results
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (results.length >= MAX_SEARCH_FILES) break
      if (EXCLUDED_SEGMENTS.has(entry.name) || isSensitiveName(entry.name) || entry.isSymbolicLink()) continue
      const path = resolve(directory, entry.name)
      if (entry.isDirectory()) await this.walk(path, results)
      else if (entry.isFile()) results.push(path)
    }
    return results
  }
}
