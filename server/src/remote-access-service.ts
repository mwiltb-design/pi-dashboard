import { passwordRecord, type PasswordRecord } from './auth.js'
import { randomUUID } from 'node:crypto'
import { renameWithRetry, retryFileOperation } from './durable-file.js'
import { unlink } from 'node:fs/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

function isTailnetHost(host: string): boolean {
  return host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/i.test(host)
}

export interface RemoteAccessState {
  enabled: boolean
  tailnetHost: string
  httpsPort: number
  tokenConfigured: boolean
  allowedOrigin: string
  serveCommand: string
  statusMessage: string
}

export class RemoteAccessService {
  private needsMigration = false
  private writing = false
  private readonly configPath: string
  private data: {
    enabled: boolean
    tailnetHost: string
    httpsPort: number
    authToken?: PasswordRecord
  }

  static open(customPath?: string): Promise<RemoteAccessService> {
    return retryFileOperation(async () => new RemoteAccessService(customPath))
  }

  constructor(customPath?: string) {
    const dataDir = resolve(homedir(), '.pi-dashboard')
    if (!customPath) mkdirSync(dataDir, { recursive: true })
    this.configPath = customPath ?? resolve(dataDir, 'remote-access.json')
    try {
      this.data = this.load()
    } catch (error) {
      // Never silently remove authentication when a protected profile is unreadable.
      throw Object.assign(new Error('Cannot read remote-access.json. Check file locks and permissions first. Restore a valid settings file only if it is damaged.'), {
        code: (error as NodeJS.ErrnoException).code,
      })
    }
  }

  private load() {
    let raw: string | undefined
    try {
      raw = readFileSync(this.configPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (raw !== undefined) {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || (parsed.authToken !== undefined && typeof parsed.authToken !== 'string')
        || (parsed.remoteEnabled !== undefined && typeof parsed.remoteEnabled !== 'boolean')
        || (parsed.enabled !== undefined && typeof parsed.enabled !== 'boolean')
        || (parsed.tailnetHost !== undefined && typeof parsed.tailnetHost !== 'string')) {
        throw new Error('Invalid remote access settings')
      }
      // Never enable a different endpoint implicitly when recovering legacy port metadata.
      const port = parsed.httpsPort === undefined ? 8443 : parsed.httpsPort
      const validPort = Number.isInteger(port) && port >= 1 && port <= 65535
      const record = parsed.passwordRecord as PasswordRecord | undefined
      if (record !== undefined && (!record || typeof record.salt !== 'string' || typeof record.digest !== 'string' || !/^[a-f0-9]{32}$/.test(record.salt) || !/^[a-f0-9]{64}$/.test(record.digest))) {
        throw new Error('Invalid remote access credential record')
      }
      const tailnetHost = typeof parsed.tailnetHost === 'string' ? parsed.tailnetHost.trim().toLowerCase() : ''
      const legacy = typeof parsed.authToken === 'string' ? parsed.authToken.trim() : ''
      this.needsMigration = Boolean(legacy)
      const authToken = record ?? (legacy ? passwordRecord(legacy) : undefined)
      const requested = (parsed.remoteEnabled ?? parsed.enabled) === true
      const validHost = isTailnetHost(tailnetHost)
      if (requested && (!validPort || !validHost)) {
        console.warn('Remote access disabled. Check the saved Tailscale hostname and HTTPS port in Settings.')
      }
      return {
        enabled: Boolean(validPort && validHost && requested && authToken),
        tailnetHost,
        httpsPort: validPort ? port : 8443,
        authToken,
      }
    }

    return {
      enabled: false,
      tailnetHost: '',
      httpsPort: 8443,
      authToken: undefined,
    }
  }

  async migrateCredentials(): Promise<void> {
    if (!this.needsMigration) return
    try {
      await this.persist(this.data)
    } catch {
      // Keep authentication active even when Windows has temporarily locked the file.
      this.data.enabled = false
      console.warn('Dashboard credential migration deferred. Remote access disabled until settings can be saved.')
    }
  }

  private async persist(next: RemoteAccessService['data']): Promise<void> {
    const { authToken, enabled, ...settings } = next
    if (this.writing) throw new Error('Settings update in progress')
    this.writing = true
    try {
      const contents = JSON.stringify({ ...settings, remoteEnabled: enabled, passwordRecord: authToken }, null, 2)
      // Keep the writer guard across retries so an older update cannot replace a newer one.
      await retryFileOperation(async () => {
        const temporary = this.configPath + '.' + randomUUID()
        try {
          writeFileSync(temporary, contents, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true })
          await renameWithRetry(temporary, this.configPath)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
            await retryFileOperation(() => unlink(temporary)).catch(() => undefined)
          }
          throw error
        }
      }, 2)
      this.needsMigration = false
      this.data = next
    } finally {
      this.writing = false
    }
  }

  detectTailnetHost(): string {
    try {
      const raw = execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })
      const status = JSON.parse(raw) as { Self?: { DNSName?: string } }
      const dns = status?.Self?.DNSName
      if (typeof dns === 'string' && dns.trim()) {
        return dns.trim().replace(/\.+$/, '')
      }
    } catch {}
    return ''
  }

  get(uiPort = 4317): RemoteAccessState {
    const detected = this.data.enabled && !this.data.tailnetHost ? this.detectTailnetHost() : ''
    const effectiveHost = this.data.tailnetHost || detected
    const httpsPort = this.data.httpsPort || 8443
    const origin = this.getAllowedOrigin() ?? ''
    const serveCmd = `tailscale serve --bg --https=${httpsPort} http://127.0.0.1:${uiPort}`

    let statusMessage = 'Local-only mode. Password not required.'
    if (this.data.enabled) {
      if (this.data.authToken) {
        statusMessage = 'Protected. Password authentication active for remote access.'
      } else {
        statusMessage = 'Warning: Remote access enabled without a password token!'
      }
    }

    return {
      enabled: this.data.enabled,
      tailnetHost: effectiveHost,
      httpsPort,
      tokenConfigured: Boolean(this.data.authToken),
      allowedOrigin: origin,
      serveCommand: serveCmd,
      statusMessage,
    }
  }

  getToken(): PasswordRecord | undefined {
    return this.data.authToken
  }

  getAllowedOrigin(): string | undefined {
    if (!this.data.enabled || !this.data.authToken || !isTailnetHost(this.data.tailnetHost)) return undefined
    return URL.parse('https://' + this.data.tailnetHost + ':' + (this.data.httpsPort || 8443))?.origin
  }

  getTailnetHost(): string | undefined {
    if (!this.data.enabled || !this.data.tailnetHost) return undefined
    return this.data.tailnetHost
  }

  async update(input: {
    enabled?: unknown
    tailnetHost?: unknown
    httpsPort?: unknown
    password?: unknown
  }, uiPort = 4317): Promise<RemoteAccessState> {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || (input.enabled !== undefined && typeof input.enabled !== 'boolean')
      || (input.password !== undefined && typeof input.password !== 'string')
      || (input.tailnetHost !== undefined && typeof input.tailnetHost !== 'string')) throw new Error('Invalid remote access settings')
    const next = { ...this.data }
    if (input.enabled !== undefined) next.enabled = input.enabled
    if (input.httpsPort !== undefined) {
      if (typeof input.httpsPort !== 'number' || !Number.isInteger(input.httpsPort) || input.httpsPort < 1 || input.httpsPort > 65535) throw new Error('Invalid HTTPS port')
      next.httpsPort = input.httpsPort
    }
    if (input.tailnetHost !== undefined) {
      const value = input.tailnetHost.trim().toLowerCase()
      // Accept pasted dashboard links, but never silently discard an explicit port.
      const match = /^(?:https?:\/\/)?([a-z0-9.-]+)(?::([0-9]{1,5}))?(?:[/?#][^\\\s]*)?$/.exec(value)
      if (value && (!match || !isTailnetHost(match[1]))) throw new Error('Configure an exact Tailscale hostname')
      if (match?.[2]) {
        const port = Number(match[2])
        if (value.startsWith('http://') || port < 1 || port > 65535 || (input.httpsPort !== undefined && input.httpsPort !== port)) {
          throw new Error('Invalid or conflicting HTTPS port')
        }
        next.httpsPort = port
      }
      next.tailnetHost = match?.[1] ?? ''
    }
    if (input.password !== undefined) {
      const password = input.password.trim()
      if (password.length > 512) throw new Error('Dashboard password exceeds 512 characters')
      next.authToken = password ? passwordRecord(password) : undefined
    }
    if (next.enabled) {
      if (!next.authToken) throw new Error('Remote access requires a password')
      next.tailnetHost ||= this.detectTailnetHost()
      if (!isTailnetHost(next.tailnetHost)) throw new Error('Configure an exact Tailscale hostname')
    }
    await this.persist(next)
    return this.get(uiPort)
  }
}
