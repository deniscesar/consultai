import { Writable } from 'node:stream'
import pino, { type Logger } from 'pino'

/**
 * Logger do serviço: escreve no terminal (stdout) e guarda os registros mais
 * recentes em memória, para o painel de depuração (GET /logs).
 */

export interface LogEntry {
  time: number
  level: number
  msg: string
  [key: string]: unknown
}

/** Campos que nunca podem aparecer nos logs */
const REDACT = [
  'password',
  '*.password',
  'token',
  '*.token',
  'apiKey',
  '*.apiKey',
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'req.headers["x-auth-token"]',
]

export class LogBuffer {
  private readonly entries: LogEntry[] = []

  constructor(private readonly capacity = 2000) {}

  push(entry: LogEntry): void {
    this.entries.push(entry)
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity)
  }

  /** Mais recentes primeiro */
  query({ minLevel = 0, after = 0, limit = 500 }: { minLevel?: number; after?: number; limit?: number }): LogEntry[] {
    const out: LogEntry[] = []
    for (let i = this.entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.entries[i]!
      if (e.time <= after) break
      if (e.level >= minLevel) out.push(e)
    }
    return out
  }

  stream(): Writable {
    return new Writable({
      write: (chunk: Buffer, _enc, done) => {
        for (const line of chunk.toString().split('\n')) {
          if (!line) continue
          try {
            const { pid: _pid, hostname: _host, ...entry } = JSON.parse(line) as LogEntry & { pid?: number; hostname?: string }
            this.push(entry)
          } catch {
            // linha que não é JSON: ignora
          }
        }
        done()
      },
    })
  }
}

export function createLogger(level: string, service: string): { logger: Logger; logs: LogBuffer } {
  const logs = new LogBuffer()
  const logger = pino(
    { level, redact: { paths: REDACT, censor: '[omitido]' }, base: { service } },
    pino.multistream([
      { stream: process.stdout, level: level as pino.Level },
      { stream: logs.stream(), level: level as pino.Level },
    ]),
  )
  return { logger, logs }
}
