import type { Logger } from 'pino'
import type { Appointment, BusyInterval, SchedulingProvider } from '../providers/types.js'
import type { HolidayCalendar } from './holidays.js'
import { addDays, localParts, weekdayOf, zonedTime, type LocalDate } from './time.js'

export interface Slot {
  start: Date
  end: Date
}

export class AppointmentNotFoundError extends Error {
  constructor(id: string) {
    super(`Consulta ${id} não encontrada`)
  }
}

export class AppointmentCancelledError extends Error {
  constructor(id: string) {
    super(`A consulta ${id} está cancelada`)
  }
}

export class SlotUnavailableError extends Error {
  constructor(reason: string) {
    super(`Horário indisponível: ${reason}`)
  }
}

interface Options {
  timeZone: string
  /** Faixas de atendimento em minutos do dia, ex.: [[480, 720], [780, 1080]] */
  workHours: [number, number][]
  /** Opções de remarcação da profissional: intervalo entre horários (min) e dias à frente */
  reschedulingFor: (professionalId: string) => { slotStepMinutes: number; searchDays: number }
  holidays: HolidayCalendar
  logger: Logger
}

const DEFAULT_DURATION_MIN = 60
const overlaps = (a: Slot, b: Slot) => a.start < b.end && b.start < a.end

/**
 * Encontra horários livres para remarcar uma consulta e faz a remarcação.
 *
 * Regras:
 *  - só segunda a sexta, fora de feriados, dentro das faixas de atendimento;
 *  - sem conflito com consultas (não canceladas) e compromissos do mesmo profissional;
 *  - a partir do dia seguinte;
 *  - um horário por dia, o mais próximo do horário original (quem marcou às 14h
 *    provavelmente prefere a tarde).
 */
export class AvailabilityService {
  private readonly log: Logger

  constructor(
    private readonly provider: SchedulingProvider,
    private opts: Options,
  ) {
    this.log = opts.logger.child({ module: 'availability' })
  }

  /** Atualiza as regras (horário de atendimento, feriados…) sem reiniciar */
  updateRules(rules: Pick<Options, 'workHours' | 'holidays'>): void {
    this.opts = { ...this.opts, ...rules }
  }

  /**
   * @param after se informado, só procura em dias posteriores ao dia deste instante
   *   (para "ver outros horários" a partir da última opção oferecida)
   */
  async findSlots(
    appointmentId: string,
    { after, limit = 3 }: { after?: Date; limit?: number } = {},
  ): Promise<{ appointment: Appointment; durationMinutes: number; slots: Slot[] }> {
    const appointment = await this.requireAppointment(appointmentId)
    if (appointment.status === 'cancelled') throw new AppointmentCancelledError(appointmentId)
    const durationMinutes = this.durationOf(appointment)
    const professionalId = this.professionalOf(appointment)
    const rules = this.opts.reschedulingFor(professionalId)
    const tz = this.opts.timeZone

    const today = localParts(new Date(), tz).date
    let firstDay = addDays(today, 1)
    if (after) {
      const afterNext = addDays(localParts(after, tz).date, 1)
      if (afterNext > firstDay) firstDay = afterNext
    }
    const lastDay = addDays(today, rules.searchDays)
    if (firstDay > lastDay) return { appointment, durationMinutes, slots: [] }

    const busy = await this.busyExcluding(professionalId, appointment.id, firstDay, addDays(lastDay, 1))
    const blockedDays = this.allDayBlocks(busy)
    const original = localParts(appointment.start, tz)
    const preferred = original.hour * 60 + original.minute

    const slots: Slot[] = []
    for (let day = firstDay; day <= lastDay && slots.length < limit; day = addDays(day, 1)) {
      if (!this.isBusinessDay(day) || blockedDays.has(day)) continue
      const candidates = this.candidatesFor(day, durationMinutes, rules.slotStepMinutes).filter(
        (c) => c.start.getTime() !== appointment.start.getTime() && !busy.some((b) => overlaps(c, b)),
      )
      if (candidates.length === 0) continue
      const minutesOf = (s: Slot) => {
        const p = localParts(s.start, tz)
        return p.hour * 60 + p.minute
      }
      candidates.sort((a, b) => Math.abs(minutesOf(a) - preferred) - Math.abs(minutesOf(b) - preferred))
      slots.push(candidates[0]!)
    }
    return { appointment, durationMinutes, slots }
  }

  /** Remarca a consulta para `start`, conferindo antes se o horário ainda está livre. */
  async reschedule(appointmentId: string, start: Date): Promise<Slot> {
    const appointment = await this.requireAppointment(appointmentId)
    if (appointment.status === 'cancelled') throw new AppointmentCancelledError(appointmentId)

    const durationMinutes = this.durationOf(appointment)
    const slot: Slot = { start, end: new Date(start.getTime() + durationMinutes * 60_000) }
    const tz = this.opts.timeZone
    const day = localParts(start, tz).date

    if (start.getTime() <= Date.now()) throw new SlotUnavailableError('horário no passado')
    if (!this.isBusinessDay(day)) throw new SlotUnavailableError('fim de semana ou feriado')
    if (!this.fitsWorkHours(slot)) throw new SlotUnavailableError('fora do horário de atendimento')

    const busy = await this.busyExcluding(this.professionalOf(appointment), appointment.id, day, addDays(day, 1))
    if (this.allDayBlocks(busy).has(day)) throw new SlotUnavailableError('dia bloqueado na agenda')
    const conflict = busy.find((b) => overlaps(slot, b))
    if (conflict) throw new SlotUnavailableError('conflito com outro horário da agenda')

    await this.provider.reschedule(appointmentId, start)
    this.log.info({ appointmentId, from: appointment.start, to: start }, 'Consulta remarcada')
    return slot
  }

  // ---------------------------------------------------------------- internos

  private async requireAppointment(id: string): Promise<Appointment> {
    const appointment = await this.provider.getAppointment(id)
    if (!appointment) throw new AppointmentNotFoundError(id)
    return appointment
  }

  private professionalOf(appointment: Appointment): string {
    if (!appointment.professional) throw new Error(`Consulta ${appointment.id} sem profissional`)
    return appointment.professional.id
  }

  private durationOf(appointment: Appointment): number {
    if (!appointment.end) return DEFAULT_DURATION_MIN
    return Math.round((appointment.end.getTime() - appointment.start.getTime()) / 60_000) || DEFAULT_DURATION_MIN
  }

  private async busyExcluding(
    professionalId: string,
    appointmentId: string,
    fromDay: LocalDate,
    toDay: LocalDate,
  ): Promise<BusyInterval[]> {
    const tz = this.opts.timeZone
    const busy = await this.provider.listBusy(professionalId, zonedTime(fromDay, 0, tz), zonedTime(toDay, 0, tz))
    // a própria consulta não conta como ocupada (ela vai sair de onde está)
    return busy.filter((b) => !(b.kind === 'appointment' && b.sourceId === appointmentId))
  }

  /** Dias inteiros bloqueados por compromissos "dia inteiro" */
  private allDayBlocks(busy: BusyInterval[]): Set<LocalDate> {
    const tz = this.opts.timeZone
    const days = new Set<LocalDate>()
    for (const b of busy) {
      if (!b.allDay) continue
      const last = localParts(new Date(Math.max(b.start.getTime(), b.end.getTime() - 1)), tz).date
      for (let d = localParts(b.start, tz).date; d <= last; d = addDays(d, 1)) days.add(d)
    }
    return days
  }

  /** Próximo dia útil (segunda a sexta, sem feriados) depois de `day` */
  nextBusinessDay(day: LocalDate): LocalDate {
    let d = addDays(day, 1)
    for (let i = 0; i < 60 && !this.isBusinessDay(d); i++) d = addDays(d, 1)
    return d
  }

  isBusinessDay(day: LocalDate): boolean {
    const wd = weekdayOf(day)
    return wd !== 0 && wd !== 6 && this.opts.holidays.holiday(day) === null
  }

  private candidatesFor(day: LocalDate, durationMinutes: number, stepMinutes: number): Slot[] {
    const now = Date.now()
    const out: Slot[] = []
    for (const [from, to] of this.opts.workHours) {
      for (let m = from; m + durationMinutes <= to; m += stepMinutes) {
        const start = zonedTime(day, m, this.opts.timeZone)
        if (start.getTime() <= now) continue
        out.push({ start, end: new Date(start.getTime() + durationMinutes * 60_000) })
      }
    }
    return out
  }

  private fitsWorkHours(slot: Slot): boolean {
    const tz = this.opts.timeZone
    const s = localParts(slot.start, tz)
    const e = localParts(slot.end, tz)
    if (s.date !== e.date && !(e.hour === 0 && e.minute === 0)) return false
    const startMin = s.hour * 60 + s.minute
    const endMin = startMin + Math.round((slot.end.getTime() - slot.start.getTime()) / 60_000)
    return this.opts.workHours.some(([from, to]) => startMin >= from && endMin <= to)
  }
}
