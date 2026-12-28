import { passwordRecord, type PasswordRecord } from './auth.js'
import { randomUUID } from 'node:crypto'
import { renameWithRetry } from './durable-file.js'
import { unlinkSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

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

  constructor(customPath?: string) {
    const dataDir = resolve(homedir(), '.pi-dashboard')
    try { mkdirSync(dataDir, { recursive: true }) } catch {}
    this.configPath = customPath ?? resolve(dataDir, 'remote-access.json')
    try {
      this.data = this.load()
    } catch {
      // Never silently remove authentication when a protected profile is unreadable.
      throw new Error('Cannot read remote-access.json. Restore a valid settings file before starting Foci.')
    }
  }

  private load() {
    if (existsSync(this.configPath)) {
      const parsed = JSON.parse(readFileSync(this.configPath, 'utf8'))
      const record = parsed.passwordRecord as PasswordRecord | undefined
      if (record !== undefined && (!record || !/^[a-f0-9]{32}$/.test(record.salt) || !/^[a-f0-9]{64}$/.test(record.digest))) {
        throw new Error('Invalid remote access credential record')
      }
      const legacy = typeof parsed.authToken === 'string' ? parsed.authToken.trim() : ''
      this.needsMigration = Boolean(legacy)
      const authToken = record ?? (legacy ? passwordRecord(legacy) : undefined)
      return {
        enabled: Boolean((parsed.remoteEnabled ?? parsed.enabled) === true && authToken),
        tailnetHost: typeof parsed.tailnetHost === 'string' ? parsed.tailnetHost.trim() : '',
        httpsPort: typeof parsed.httpsPort === 'number' ? parsed.httpsPort : 8443,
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
    const temporary = this.configPath + '.' + randomUUID()
    if (this.writing) throw new Error('Settings update in progress')
    this.writing = true
    try {
      writeFileSync(temporary, JSON.stringify({ ...settings, remoteEnabled: enabled, passwordRecord: authToken }, null, 2),
        { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true })
      await renameWithRetry(temporary, this.configPath)
      this.needsMigration = false
      this.data = next
    } catch (error) {
      try { unlinkSync(temporary) } catch {}
      throw error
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
    const detected = this.data.enabled ? this.detectTailnetHost() : ''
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
    if (!this.data.enabled || !this.data.authToken || !/^(?:[a-z0-9][a-z0-9-]*\.)+ts\.net$/i.test(this.data.tailnetHost)) return undefined
    return URL.parse('https://' + this.data.tailnetHost + ':' + (this.data.httpsPort || 8443))?.origin
  }

  getTailnetHost(): string | undefined {
    if (!this.data.enabled || !this.data.tailnetHost) return undefined
    return this.data.tailnetHost
  }

  async update(input: {
    enabled?: boolean
    tailnetHost?: string
    httpsPort?: number
    password?: string
  }, uiPort = 4317): Promise<RemoteAccessState> {
    const next = { ...this.data }
    if (input.enabled !== undefined) next.enabled = input.enabled
    if (input.httpsPort !== undefined) {
      if (!Number.isInteger(input.httpsPort) || input.httpsPort < 1 || input.httpsPort > 65535) throw new Error('Invalid HTTPS port')
      next.httpsPort = input.httpsPort
    }
    if (input.tailnetHost !== undefined) {
      const value = input.tailnetHost.trim().toLowerCase().replace(/^https?:\/\//, '')
      next.tailnetHost = value ? URL.parse('https://' + value)?.hostname ?? '' : ''
    }
    if (input.password !== undefined) {
      const password = input.password.trim()
      if (password.length > 512) throw new Error('Dashboard password exceeds 512 characters')
      next.authToken = password ? passwordRecord(password) : undefined
    }
    if (next.enabled) {
      if (!next.authToken) throw new Error('Remote access requires a password')
      next.tailnetHost ||= this.detectTailnetHost()
      if (!/^(?:[a-z0-9][a-z0-9-]*\.)+ts\.net$/i.test(next.tailnetHost)) throw new Error('Configure an exact Tailscale hostname')
    }
    await this.persist(next)
    return this.get(uiPort)
  }
}
