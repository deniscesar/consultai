import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Sessão sem estado: o cookie leva "<dados>.<assinatura HMAC>".
 * Sem a SESSION_SECRET não é possível forjar nem alterar a sessão.
 */

export interface Session {
  username: string
  /** Expira em (ms desde 1970) */
  exp: number
}

export class SessionSigner {
  constructor(
    private readonly secret: string,
    private readonly ttlMs: number,
  ) {}

  create(username: string): { token: string; session: Session } {
    const session: Session = { username, exp: Date.now() + this.ttlMs }
    const payload = Buffer.from(JSON.stringify(session)).toString('base64url')
    return { token: `${payload}.${this.sign(payload)}`, session }
  }

  verify(token: string | undefined): Session | null {
    if (!token) return null
    const [payload, signature] = token.split('.')
    if (!payload || !signature) return null
    const expected = Buffer.from(this.sign(payload))
    const given = Buffer.from(signature)
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
    try {
      const session = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Session
      return typeof session.username === 'string' && session.exp > Date.now() ? session : null
    } catch {
      return null
    }
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.secret).update(payload).digest('base64url')
  }
}
