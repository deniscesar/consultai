/** Bloqueia o login por um tempo depois de várias senhas erradas (por IP). */
export class LoginThrottle {
  private readonly failures = new Map<string, { count: number; until: number }>()

  constructor(
    private readonly maxFailures = 5,
    private readonly lockMs = 15 * 60_000,
  ) {}

  /** Segundos até poder tentar de novo, ou 0 se liberado */
  retryAfter(key: string): number {
    const f = this.failures.get(key)
    if (!f || f.count < this.maxFailures) return 0
    const left = f.until - Date.now()
    if (left <= 0) {
      this.failures.delete(key)
      return 0
    }
    return Math.ceil(left / 1000)
  }

  fail(key: string): void {
    const f = this.failures.get(key) ?? { count: 0, until: 0 }
    f.count++
    f.until = Date.now() + this.lockMs
    this.failures.set(key, f)
    if (this.failures.size > 10_000) this.failures.delete(this.failures.keys().next().value!)
  }

  succeed(key: string): void {
    this.failures.delete(key)
  }
}
