import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger } from 'pino'
import type { AppointmentConfirmationService } from '../appointments/appointment-flow.service.js'
import { addDays, localParts, weekdayOf, zonedTime, type LocalDate } from '../infra/time.js'
import type { SchedulingClient } from '../scheduling/scheduling.client.js'
import type { WhatsAppSettings } from '../settings.js'
import { WhatsAppError, type WhatsAppService } from '../whatsapp/whatsapp.service.js'

export type ItemResult = 'sent' | 'would_send' | 'already_sent' | 'skipped' | 'failed'

export interface RunReport {
  runAt: string
  trigger: 'auto' | 'manual'
  dryRun: boolean
  runDate: LocalDate
  targetDate: LocalDate
  /** Profissionais escolhidas no envio manual; null = as ativas da configuração */
  professionalIds: string[] | null
  counts: Record<ItemResult, number>
  items: {
    appointmentId: string
    patientName: string
    professionalName: string | null
    start: string
    /** Só os 4 últimos dígitos */
    phoneEnd: string | null
    result: ItemResult
    reason?: string
  }[]
  /** Erro que impediu o envio inteiro (ex.: Simples Dental fora do ar) */
  error?: string
}

interface State {
  /** "<idConsulta>@<início ISO>" -> quando foi enviado */
  sent: Record<string, string>
  /** Último dia em que o envio automático rodou */
  lastAutoRunDate: LocalDate | null
  lastRun: RunReport | null
}

export class RunInProgressError extends Error {
  constructor() {
    super('Já existe um envio em andamento')
  }
}

/** Depois do horário, até quando ainda vale fazer o envio atrasado (serviço estava fora do ar) */
const CATCH_UP_WINDOW_MS = 6 * 3600_000
/** Se o WhatsApp estiver desconectado na hora do envio, tenta de novo a cada… */
const RETRY_MS = 10 * 60_000
/** Máximo de tentativas do envio automático por dia (evita bloquear o login no Simples Dental) */
const MAX_AUTO_ATTEMPTS = 3
/** Registros de envio guardados (para evitar duplicatas) */
const KEEP_SENT_DAYS = 30

/**
 * Envia automaticamente, de segunda a sexta no horário configurado, as confirmações
 * das consultas do próximo dia útil (sexta → segunda). Nunca envia duas vezes a
 * mesma consulta para o mesmo horário.
 */
export class ConfirmationScheduler {
  private state: State
  private timer: NodeJS.Timeout | null = null
  private running = false
  /** Envio em andamento (para mostrar o progresso no painel) */
  private current: { report: RunReport; total: number } | null = null
  private nextRunAt: Date | null = null
  /** Tentativas do envio automático hoje: dia -> quantidade */
  private attempts: { day: LocalDate; count: number } = { day: '', count: 0 }
  private retryTimer: NodeJS.Timeout | null = null
  private readonly log: Logger

  constructor(
    private readonly deps: {
      whatsapp: WhatsAppService
      flow: AppointmentConfirmationService
      scheduling: SchedulingClient
      settings: () => WhatsAppSettings
      statePath: string
      timeZone: string
      logger: Logger
    },
  ) {
    this.log = deps.logger.child({ module: 'auto-confirmation' })
    this.state = this.load()
  }

  /** Agenda o próximo envio e faz o envio atrasado de hoje, se for o caso */
  start(): void {
    this.reschedule()
    void this.catchUp()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.timer = null
    this.retryTimer = null
  }

  /** Recalcula o próximo envio (chamar quando as configurações mudarem) */
  reschedule(): void {
    this.stop()
    const cfg = this.deps.settings().autoConfirmation
    if (!cfg.enabled) {
      this.nextRunAt = null
      this.log.info('Envio automático desligado')
      return
    }
    this.nextRunAt = this.computeNextRun(new Date())
    const delay = Math.min(this.nextRunAt.getTime() - Date.now(), 2 ** 31 - 1)
    this.timer = setTimeout(() => void this.onTimer(), Math.max(delay, 0))
    this.log.info({ nextRunAt: this.nextRunAt }, 'Próximo envio automático agendado')
  }

  status() {
    const cfg = this.deps.settings().autoConfirmation
    return {
      enabled: cfg.enabled,
      time: cfg.time,
      nextRunAt: this.nextRunAt,
      running: this.running,
      progress: this.current
        ? {
            trigger: this.current.report.trigger,
            targetDate: this.current.report.targetDate,
            professionalIds: this.current.report.professionalIds,
            total: this.current.total,
            done: this.current.report.items.length,
            counts: this.current.report.counts,
          }
        : null,
      lastAutoRunDate: this.state.lastAutoRunDate,
      lastRun: this.state.lastRun,
    }
  }

  /**
   * Executa o envio para o próximo dia útil.
   * @param dryRun só mostra o que seria enviado, sem enviar
   */
  /**
   * Começa um envio em segundo plano e retorna na hora (com intervalo de 1 min
   * entre mensagens, um envio pode levar muitos minutos). Acompanhe por status().
   */
  startRun(trigger: 'auto' | 'manual', opts: { professionalIds?: string[] } = {}): void {
    if (this.running) throw new RunInProgressError()
    this.run(trigger, opts).catch((err) => this.log.error({ err }, 'Erro no envio de confirmações'))
  }

  async run(
    trigger: 'auto' | 'manual',
    { dryRun = false, professionalIds }: { dryRun?: boolean; professionalIds?: string[] } = {},
  ): Promise<RunReport> {
    if (this.running) throw new RunInProgressError()
    this.running = true
    const runDate = this.today()
    try {
      const report = await this.execute(trigger, runDate, dryRun, professionalIds)
      if (!dryRun) {
        this.state.lastRun = report
        if (trigger === 'auto' && !report.error) this.state.lastAutoRunDate = runDate
        this.save()
      }
      return report
    } finally {
      this.running = false
      this.current = null
    }
  }

  // ---------------------------------------------------------------- internos

  private async onTimer(): Promise<void> {
    await this.runAuto()
    this.reschedule()
  }

  private async catchUp(): Promise<void> {
    const cfg = this.deps.settings().autoConfirmation
    const today = this.today()
    if (!cfg.enabled || this.state.lastAutoRunDate === today || !this.isRunDay(today)) return
    const at = zonedTime(today, this.minutesOf(cfg.time), this.deps.timeZone)
    const late = Date.now() - at.getTime()
    if (late < 0 || late > CATCH_UP_WINDOW_MS) return
    this.log.warn({ scheduledFor: at }, 'Envio automático de hoje não foi feito; fazendo agora')
    await this.runAuto()
  }

  private async runAuto(): Promise<void> {
    const today = this.today()
    if (!this.deps.settings().autoConfirmation.enabled || this.state.lastAutoRunDate === today) return
    if (this.attempts.day !== today) this.attempts = { day: today, count: 0 }
    if (this.attempts.count >= MAX_AUTO_ATTEMPTS) return
    this.attempts.count++

    let problem: string | null = null
    if (!(await this.waitForWhatsApp(120_000))) {
      problem = 'WhatsApp desconectado na hora do envio automático'
    } else {
      try {
        const report = await this.run('auto')
        if (report.error) problem = report.error
      } catch (err) {
        if (err instanceof RunInProgressError) return
        this.log.error({ err }, 'Erro no envio automático')
        problem = 'Erro no envio automático'
      }
    }
    if (!problem) return

    if (this.attempts.count < MAX_AUTO_ATTEMPTS) {
      this.log.error({ attempt: this.attempts.count, problem }, `${problem}; nova tentativa em 10 minutos`)
      if (this.retryTimer) clearTimeout(this.retryTimer)
      this.retryTimer = setTimeout(() => void this.catchUp(), RETRY_MS)
    } else {
      this.log.error(
        { attempt: this.attempts.count, problem },
        `${problem}; desistindo por hoje. Use "Enviar agora" no painel depois de resolver.`,
      )
    }
  }

  private async execute(
    trigger: 'auto' | 'manual',
    runDate: LocalDate,
    dryRun: boolean,
    professionalIds?: string[],
  ): Promise<RunReport> {
    const report: RunReport = {
      runAt: new Date().toISOString(),
      trigger,
      dryRun,
      runDate,
      targetDate: this.nextWeekday(runDate),
      professionalIds: professionalIds?.length ? professionalIds : null,
      counts: { sent: 0, would_send: 0, already_sent: 0, skipped: 0, failed: 0 },
      items: [],
    }

    let batch
    try {
      batch = await this.deps.scheduling.confirmationBatch(runDate, professionalIds)
    } catch (err) {
      this.log.error({ err }, 'Falha ao buscar as consultas no serviço de agendamentos')
      report.error = 'Não foi possível buscar as consultas no Simples Dental'
      return report
    }
    report.targetDate = batch.targetDate
    this.log.info({ trigger, dryRun, professionalIds, targetDate: batch.targetDate, total: batch.items.length }, 'Iniciando envio de confirmações')

    if (!dryRun) this.current = { report, total: batch.items.length }
    for (const item of batch.items) {
      const entry: RunReport['items'][number] = {
        appointmentId: item.appointmentId,
        patientName: item.patientName,
        professionalName: item.professionalName,
        start: item.start.toISOString(),
        phoneEnd: item.phone ? item.phone.slice(-4) : null,
        result: 'skipped',
        reason: item.reason,
      }
      const key = `${item.appointmentId}@${item.start.toISOString()}`

      if (!item.eligible || !item.phone) {
        entry.result = 'skipped'
      } else if (this.state.sent[key]) {
        entry.result = 'already_sent'
        entry.reason = `Enviada em ${new Date(this.state.sent[key]).toLocaleString('pt-BR', { timeZone: this.deps.timeZone })}`
      } else if (dryRun) {
        entry.result = 'would_send'
      } else {
        try {
          await this.deps.flow.send({
            appointmentId: item.appointmentId,
            phone: item.phone,
            patientName: item.patientName,
            dateTime: item.start,
            professional: item.professionalName ?? undefined,
          })
          entry.result = 'sent'
          this.state.sent[key] = new Date().toISOString()
          this.save() // grava a cada envio: se cair no meio, não reenvia os já enviados
        } catch (err) {
          entry.result = 'failed'
          entry.reason =
            err instanceof WhatsAppError
              ? err.code === 'NOT_ON_WHATSAPP'
                ? 'O número não tem WhatsApp'
                : err.message
              : 'Erro ao enviar'
          this.log.error({ err, appointmentId: item.appointmentId }, 'Falha ao enviar confirmação')
        }
      }
      report.counts[entry.result]++
      report.items.push(entry)
    }

    this.pruneSent()
    this.log.info({ trigger, dryRun, targetDate: report.targetDate, counts: report.counts }, 'Envio de confirmações concluído')
    return report
  }

  private async waitForWhatsApp(timeoutMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      if (this.deps.whatsapp.getStatus().status === 'connected') return true
      await new Promise((r) => setTimeout(r, 2000))
    }
    return this.deps.whatsapp.getStatus().status === 'connected'
  }

  private computeNextRun(now: Date): Date {
    const minutes = this.minutesOf(this.deps.settings().autoConfirmation.time)
    const today = localParts(now, this.deps.timeZone).date
    for (let i = 0; i < 8; i++) {
      const day = addDays(today, i)
      if (!this.isRunDay(day)) continue
      const at = zonedTime(day, minutes, this.deps.timeZone)
      if (at > now) return at
    }
    throw new Error('Não foi possível calcular o próximo envio')
  }

  /** Envio roda de segunda a sexta */
  private isRunDay(day: LocalDate): boolean {
    const wd = weekdayOf(day)
    return wd >= 1 && wd <= 5
  }

  /** Estimativa do dia alvo antes de consultar o serviço (sexta → segunda) */
  private nextWeekday(day: LocalDate): LocalDate {
    let d = addDays(day, 1)
    while (!this.isRunDay(d)) d = addDays(d, 1)
    return d
  }

  private minutesOf(hhmm: string): number {
    const [h, m] = hhmm.split(':').map(Number) as [number, number]
    return h * 60 + m
  }

  private today(): LocalDate {
    return localParts(new Date(), this.deps.timeZone).date
  }

  private pruneSent(): void {
    const limit = Date.now() - KEEP_SENT_DAYS * 86400_000
    for (const [k, at] of Object.entries(this.state.sent)) {
      if (new Date(at).getTime() < limit) delete this.state.sent[k]
    }
  }

  private load(): State {
    try {
      const s = JSON.parse(readFileSync(this.deps.statePath, 'utf8')) as Partial<State>
      return { sent: s.sent ?? {}, lastAutoRunDate: s.lastAutoRunDate ?? null, lastRun: s.lastRun ?? null }
    } catch {
      return { sent: {}, lastAutoRunDate: null, lastRun: null }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.deps.statePath), { recursive: true })
    const tmp = `${this.deps.statePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state, null, 2))
    renameSync(tmp, this.deps.statePath)
  }
}
