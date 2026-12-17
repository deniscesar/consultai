import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { z } from 'zod'

/**
 * Configurações editáveis pelo painel, gravadas em um arquivo JSON.
 * Os valores do arquivo têm prioridade sobre os padrões (vindos do .env).
 */
export class SettingsStore<S extends z.ZodType<Record<string, unknown>>> {
  private current: z.infer<S>
  private readonly listeners: ((s: z.infer<S>) => void)[] = []

  constructor(
    private readonly path: string,
    private readonly schema: S,
    private readonly defaults: z.infer<S>,
  ) {
    this.current = this.load()
  }

  get(): z.infer<S> {
    return this.current
  }

  getDefaults(): z.infer<S> {
    return this.defaults
  }

  /** Valida, grava e aplica. Lança ZodError se inválido. */
  update(value: unknown): z.infer<S> {
    const next = this.schema.parse(value) as z.infer<S>
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2))
    renameSync(tmp, this.path) // troca atômica: nunca deixa o arquivo pela metade
    this.current = next
    for (const fn of this.listeners) fn(next)
    return next
  }

  onChange(fn: (s: z.infer<S>) => void): void {
    this.listeners.push(fn)
  }

  private load(): z.infer<S> {
    let saved: Record<string, unknown> = {}
    try {
      saved = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>
    } catch {
      return this.defaults // arquivo ainda não existe
    }
    const merged = deepMerge(this.defaults as Record<string, unknown>, saved)
    const parsed = this.schema.safeParse(merged)
    if (!parsed.success) {
      console.error(`Configurações inválidas em ${this.path}; usando os padrões.`)
      return this.defaults
    }
    return parsed.data as z.infer<S>
  }
}

function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(over)) {
    const b = base[k]
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && b && typeof b === 'object' && !Array.isArray(b)
        ? deepMerge(b as Record<string, unknown>, v as Record<string, unknown>)
        : v
  }
  return out
}
