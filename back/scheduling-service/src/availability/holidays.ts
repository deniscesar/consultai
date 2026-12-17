import { addDays, type LocalDate } from './time.js'

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher) */
function easter(year: number): LocalDate {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const FIXED: Record<string, string> = {
  '01-01': 'Confraternização Universal',
  '04-21': 'Tiradentes',
  '05-01': 'Dia do Trabalho',
  '09-07': 'Independência',
  '10-12': 'Nossa Senhora Aparecida',
  '11-02': 'Finados',
  '11-15': 'Proclamação da República',
  '11-20': 'Dia da Consciência Negra',
  '12-25': 'Natal',
}

/** Feriados nacionais + Carnaval, Sexta-feira Santa e Corpus Christi (pontos facultativos usuais) */
function nationalHolidays(year: number): Map<LocalDate, string> {
  const map = new Map<LocalDate, string>()
  for (const [md, name] of Object.entries(FIXED)) map.set(`${year}-${md}`, name)
  const e = easter(year)
  map.set(addDays(e, -48), 'Carnaval')
  map.set(addDays(e, -47), 'Carnaval')
  map.set(addDays(e, -2), 'Sexta-feira Santa')
  map.set(addDays(e, 60), 'Corpus Christi')
  return map
}

export class HolidayCalendar {
  private readonly cache = new Map<number, Map<LocalDate, string>>()

  /**
   * @param extra feriados locais/recessos: "YYYY-MM-DD" (data única) ou "MM-DD" (todo ano)
   */
  constructor(private readonly extra: string[] = []) {
    for (const e of extra) {
      if (!/^(\d{4}-)?\d{2}-\d{2}$/.test(e)) throw new Error(`Feriado inválido: "${e}" (use YYYY-MM-DD ou MM-DD)`)
    }
  }

  /** Nome do feriado, ou null se for dia normal */
  holiday(date: LocalDate): string | null {
    const year = Number(date.slice(0, 4))
    let map = this.cache.get(year)
    if (!map) {
      map = nationalHolidays(year)
      for (const e of this.extra) {
        map.set(e.length === 5 ? `${year}-${e}` : e, 'Feriado local')
      }
      this.cache.set(year, map)
    }
    return map.get(date) ?? null
  }
}
