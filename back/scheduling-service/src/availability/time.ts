/**
 * Utilitários de data em um fuso horário específico (ex.: America/Sao_Paulo),
 * independente do fuso do servidor.
 */

/** Dia no calendário local, no formato YYYY-MM-DD */
export type LocalDate = string

export interface LocalParts {
  date: LocalDate
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0 = domingo … 6 = sábado */
  weekday: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, f)
  }
  return f
}

export function localParts(date: Date, timeZone: string): LocalParts {
  const p = Object.fromEntries(formatter(timeZone).formatToParts(date).map((x) => [x.type, x.value]))
  const year = Number(p.year)
  const month = Number(p.month)
  const day = Number(p.day)
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    year,
    month,
    day,
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  }
}

/** Diferença (ms) entre o horário local no fuso e UTC, no instante dado */
function offsetMs(date: Date, timeZone: string): number {
  const p = Object.fromEntries(formatter(timeZone).formatToParts(date).map((x) => [x.type, x.value]))
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!)
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

/** "2027-01-12" + 14h30 no fuso -> instante UTC */
export function zonedTime(date: LocalDate, minutesOfDay: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const guess = Date.UTC(y, m - 1, d, Math.floor(minutesOfDay / 60), minutesOfDay % 60)
  let result = guess - offsetMs(new Date(guess), timeZone)
  // segunda passada corrige mudanças de horário de verão perto do instante
  result = guess - offsetMs(new Date(result), timeZone)
  return new Date(result)
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

export function weekdayOf(date: LocalDate): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** "08:00-12:00,13:00-18:00" -> [[480, 720], [780, 1080]] (minutos do dia) */
export function parseWorkHours(value: string): [number, number][] {
  const toMin = (hhmm: string) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
    if (!match) throw new Error(`Horário inválido: "${hhmm}" (use HH:MM)`)
    return Number(match[1]) * 60 + Number(match[2])
  }
  const ranges = value
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [a, b] = r.split('-')
      if (!a || !b) throw new Error(`Faixa inválida: "${r}" (use HH:MM-HH:MM)`)
      const range: [number, number] = [toMin(a), toMin(b)]
      if (range[0] >= range[1]) throw new Error(`Faixa inválida: "${r}"`)
      return range
    })
    .sort((x, y) => x[0] - y[0])
  if (ranges.length === 0) throw new Error('Informe ao menos uma faixa de horário')
  return ranges
}
