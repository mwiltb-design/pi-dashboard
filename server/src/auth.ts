import { createHash, scrypt, scryptSync, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'

const COOKIE_NAME = 'pi_dashboard_session'
const SESSION_TTL_MS = 12 * 60 * 60 * 1_000

function tokenDigest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function cookieValue(headers: IncomingHttpHeaders): string | undefined {
  const cookie = headers.cookie ?? ''
  for (const part of cookie.split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === COOKIE_NAME) {
      try { return decodeURIComponent(value.join('=')) } catch { return undefined }
    }
  }
  return undefined
}

export interface PasswordRecord { salt: string; digest: string }

export function passwordRecord(password: string): PasswordRecord {
  const salt = randomBytes(16).toString('hex')
  return { salt, digest: scryptSync(password, salt, 32).toString('hex') }
}

export class DashboardAuth {
  private readonly sessions = new Map<string, number>()
  private pending = 0
  private token: string | PasswordRecord | undefined = undefined

  constructor(initialToken?: string | PasswordRecord) {
    if (initialToken) {
      this.setToken(initialToken)
    }
  }

  get busy(): boolean {
    // Leave capacity for filesystem work in the default libuv pool.
    return this.pending >= 2
  }

  get enabled(): boolean {
    return this.token !== undefined
  }

  clearSessions(): void {
    this.sessions.clear()
  }

  setToken(token: string | PasswordRecord | undefined): void {
    const clean = typeof token === 'string' ? token.trim() : token
    if (clean && typeof clean !== 'string' && this.token && typeof this.token !== 'string'
      && clean.salt === this.token.salt && clean.digest === this.token.digest) return
    if ((clean || undefined) !== this.token) this.sessions.clear()
    this.token = clean ? clean : undefined
  }

  sessionId(request: { headers: IncomingHttpHeaders }): string | undefined {
    return cookieValue(request.headers)
  }

  authenticate(request: { headers: IncomingHttpHeaders }): boolean {
    if (!this.enabled) return true
    const session = cookieValue(request.headers)
    const expiresAt = session ? this.sessions.get(session) : undefined
    if (!session || !expiresAt || expiresAt <= Date.now()) {
      if (session) this.sessions.delete(session)
      return false
    }
    this.sessions.set(session, Date.now() + SESSION_TTL_MS)
    return true
  }

  async login(request: { headers: IncomingHttpHeaders }, response: ServerResponse, suppliedToken: unknown): Promise<boolean> {
    if (!this.enabled) return true
    if (typeof suppliedToken !== 'string' || suppliedToken.length > 512) return false
    if (this.busy) return false
    const token = this.token!
    this.pending++
    try {
      const supplied = typeof token === 'string' ? tokenDigest(suppliedToken)
        : await new Promise<Buffer>((resolve, reject) => {
            scrypt(suppliedToken, token.salt, 32, (error, key) => error ? reject(error) : resolve(key))
          })
      const expected = typeof token === 'string' ? tokenDigest(token) : Buffer.from(token.digest, 'hex')
      if (this.token !== token || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false
    } finally {
      this.pending--
    }
    const session = randomBytes(32).toString('base64url')
    this.sessions.set(session, Date.now() + SESSION_TTL_MS)
    response.setHeader('set-cookie', `${COOKIE_NAME}=${encodeURIComponent(session)}; HttpOnly; Path=/; SameSite=Strict${this.isSecure(request) ? '; Secure' : ''}`)
    return true
  }

  logout(request: { headers: IncomingHttpHeaders }, response: ServerResponse): void {
    const session = cookieValue(request.headers)
    if (session) this.sessions.delete(session)
    response.setHeader('set-cookie', `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict${this.isSecure(request) ? '; Secure' : ''}`)
  }

  originAllowed(request: { headers: IncomingHttpHeaders }, allowedOrigins: Set<string>, required = false): boolean {
    const origin = request.headers.origin
    if (typeof origin !== 'string') return false
    return allowedOrigins.has(origin) && (!required || this.authenticate(request))
  }

  private isSecure(request: { headers: IncomingHttpHeaders }): boolean {
    const origin = URL.parse(request.headers.origin ?? '')
    const host = request.headers.host?.toLowerCase()
    if (!host || origin?.protocol !== 'https:') return false
    const rawOrigin = request.headers.origin?.toLowerCase()
    if (rawOrigin !== origin.origin && (origin.port || rawOrigin !== origin.origin + ':443')) return false
    return host === origin.host || (!origin.port && host === origin.host + ':443')
  }
}

export const authCookieName = COOKIE_NAME
