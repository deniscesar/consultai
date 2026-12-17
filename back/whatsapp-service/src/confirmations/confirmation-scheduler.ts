import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger } from 'pino'
import type { AppointmentConfirmationService } from '../appointments/appointment-flow.service.js'
import { addDays, localParts, weekdayOf, zonedTime, type LocalDate } from '../infra/time.js'
import type { AutoProfessional, SchedulingClient } from '../scheduling/scheduling.client.js'
import { WhatsAppError, type WhatsAppService } from '../whatsapp/whatsapp.service.js'

export type ItemResult = 'sent' | 'would_send' | 'already_sent' | 'skipped' | 'failed'

export interface RunReport {
  runAt: string
  trigger: 'auto' | 'manual'
  dryRun: boolean
  runDate: LocalDate
  targetDate: LocalDate
  /** Profissionais do envio; null = as ativas da configuração */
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
  /** Último dia em que o envio automático de cada profissional rodou: id -> dia */
  lastAutoRunByProfessional: Record<string, LocalDate>
  lastRun: RunReport | null
}

export class RunInProgressError extends Error {
  constructor() {
    super('Já existe um envio em andamento')
  }
}

/** De quanto em quanto tempo o agendador confere se há envio a fazer (e relê a configuração) */
const TICK_MS = 30_000
/** Depois do horário, até quando ainda vale fazer o envio atrasado (serviço estava fora do ar) */
const CATCH_UP_WINDOW_MS = 6 * 3600_000
/** Após uma falha, espera antes de tentar de novo */
const RETRY_MS = 10 * 60_000
/** Máximo de tentativas por profissional por dia (evita bloquear o login no Simples Dental) */
const MAX_AUTO_ATTEMPTS = 3
/** Registros de envio guardados (para evitar duplicatas) */
const KEEP_SENT_DAYS = 30

/**
 * Envio automático por profissional: de segunda a sexta, no horário configurado para
 * cada uma (painel → Configurações → Atendimento → Profissionais), envia as confirmações
 * das consultas do próximo dia útil (sexta → segunda). Nunca envia duas vezes a mesma
 * consulta para o mesmo horário.
 */
export class ConfirmationScheduler {
  private state: State
  private tickTimer: NodeJS.Timeout | null = null
  private ticking = false
  private running = false
  /** Envio em andamento (para mostrar o progresso no painel) */
  private current: { report: RunReport; total: number } | null = null

  /** Configuração lida do serviço de agendamentos */
  private professionals: AutoProfessional[] = []
  private configLoaded = false
  private configLoadedAt = 0
  private configError: string | null = null
  /** Ligada (ou horário mudado) depois do horário de hoje: só começa no próximo dia útil */
  private readonly skipToday: Record<string, LocalDate> = {}
  private readonly attempts: Record<string, { day: LocalDate; count: number; nextAt: number }> = {}
  private readonly log: Logger

  constructor(
    private readonly deps: {
      whatsapp: WhatsAppService
      flow: AppointmentConfirmationService
      scheduling: SchedulingClient
      statePath: string
      timeZone: string
      logger: Logger
    },
  ) {
    this.log = deps.logger.child({ module: 'auto-confirmation' })
    this.state = this.load()
  }

  start(): void {
    void this.tick()
    this.tickTimer = setInterval(() => void this.tick(), TICK_MS)
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.tickTimer = null
  }

  async status() {
    if (Date.now() - this.configLoadedAt > 5000) await this.refreshConfig()
    const now = new Date()
    return {
      running: this.running,
      configError: this.configError,
      professionals: this.professionals.map((p) => ({
        id: String(p.id),
        name: p.name,
        active: p.active,
        enabled: p.active && p.autoConfirmation.enabled,
        time: p.autoConfirmation.time,
        nextRunAt: this.nextRunOf(p, now),
        lastAutoRunDate: this.state.lastAutoRunByProfessional[String(p.id)] ?? null,
      })),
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
      lastRun: this.state.lastRun,
    }
  }

  /**
   * Começa um envio em segundo plano e retorna na hora (com intervalo de 1 min
   * entre mensagens, um envio pode levar muitos minutos). Acompanhe por status().
   */
  startRun(trigger: 'auto' | 'manual', opts: { professionalIds?: string[] } = {}): void {
    if (this.running) throw new RunInProgressError()
    this.run(trigger, opts).catch((err) => this.log.error({ err }, 'Erro no envio de confirmações'))
  }

  /**
   * Executa o envio para o próximo dia útil.
   * @param dryRun só mostra o que seria enviado, sem enviar
   */
  async run(
    trigger: 'auto' | 'manual',
    { dryRun = false, professionalIds }: { dryRun?: boolean; professionalIds?: string[] } = {},
  ): Promise<RunReport> {
    if (this.running) throw new RunInProgressError()
    this.running = true
    try {
      const report = await this.execute(trigger, this.today(), dryRun, professionalIds)
      if (!dryRun) {
        this.state.lastRun = report
        this.save()
      }
      return report
    } finally {
      this.running = false
      this.current = null
    }
  }

  // ---------------------------------------------------------------- agendamento

  /** Relê a configuração e dispara o envio das profissionais cujo horário chegou */
  private async tick(): Promise<void> {
    if (this.ticking) return
    this.ticking = true
    try {
      await this.refreshConfig()
      if (this.running) return // outro envio em andamento: confere de novo no próximo ciclo

      const now = new Date()
      const due = this.professionals.filter((p) => this.isDue(p, now))
      if (due.length === 0) return
      const ids = due.map((p) => String(p.id))
      const today = this.today()
      for (const id of ids) {
        const a = this.attempts[id]
        this.attempts[id] = a && a.day === today ? { ...a, count: a.count + 1 } : { day: today, count: 1, nextAt: 0 }
      }

      let problem: string | null = null
      if (this.deps.whatsapp.getStatus().status !== 'connected') {
        problem = 'WhatsApp desconectado na hora do envio automático'
      } else {
        this.log.info({ professionals: due.map((p) => p.name) }, 'Envio automático iniciado')
        try {
          const report = await this.run('auto', { professionalIds: ids })
          if (report.error) problem = report.error
        } catch (err) {
          if (err instanceof RunInProgressError) {
            for (const id of ids) this.attempts[id]!.count-- // não conta como tentativa
            return
          }
          this.log.error({ err }, 'Erro no envio automático')
          problem = 'Erro no envio automático'
        }
      }

      if (!problem) {
        for (const id of ids) this.state.lastAutoRunByProfessional[id] = today
        this.save()
        return
      }
      for (const p of due) {
        const a = this.attempts[String(p.id)]!
        a.nextAt = Date.now() + RETRY_MS
        if (a.count < MAX_AUTO_ATTEMPTS) {
          this.log.error({ professional: p.name, attempt: a.count, problem }, `${problem}; nova tentativa em 10 minutos`)
        } else {
          this.log.error(
            { professional: p.name, attempt: a.count, problem },
            `${problem}; desistindo por hoje. Use "Enviar agora" no painel depois de resolver.`,
          )
        }
      }
    } catch (err) {
      this.log.error({ err }, 'Erro no agendador de confirmações')
    } finally {
      this.ticking = false
    }
  }

  private async refreshConfig(): Promise<void> {
    let next: AutoProfessional[]
    try {
      next = await this.deps.scheduling.professionals()
      this.configError = null
    } catch (err) {
      if (!this.configError) this.log.error({ err }, 'Não foi possível ler as profissionais no serviço de agendamentos')
      this.configError = 'Serviço de agendamentos indisponível'
      return
    }

    // Ligada (ou horário mudado) depois do horário de hoje: não dispara agora, começa no próximo dia útil.
    // Na primeira leitura (serviço acabou de subir) não marca: assim o envio atrasado acontece.
    if (this.configLoaded) {
      const today = this.today()
      const now = Date.now()
      for (const p of next) {
        const before = this.professionals.find((x) => x.id === p.id)
        const wasOn = before ? before.active && before.autoConfirmation.enabled : false
        const isOn = p.active && p.autoConfirmation.enabled
        const changed = !wasOn || before!.autoConfirmation.time !== p.autoConfirmation.time
        if (isOn && changed) {
          const at = zonedTime(today, this.minutesOf(p.autoConfirmation.time), this.deps.timeZone).getTime()
          if (at <= now) {
            this.skipToday[String(p.id)] = today
            this.log.info({ professional: p.name }, 'Envio automático ligado após o horário de hoje: começa no próximo dia útil')
          }
        }
        if (isOn !== wasOn) this.log.info({ professional: p.name, enabled: isOn, time: p.autoConfirmation.time }, 'Envio automático alterado')
      }
    }
    this.professionals = next
    this.configLoaded = true
    this.configLoadedAt = Date.now()
  }

  /** O envio desta profissional deve acontecer agora? */
  private isDue(p: AutoProfessional, now: Date): boolean {
    if (!p.active || !p.autoConfirmation.enabled) return false
    const id = String(p.id)
    const today = localParts(now, this.deps.timeZone).date
    if (!this.isRunDay(today)) return false
    if (this.state.lastAutoRunByProfessional[id] === today || this.skipToday[id] === today) return false
    const a = this.attempts[id]
    if (a && a.day === today && (a.count >= MAX_AUTO_ATTEMPTS || a.nextAt > now.getTime())) return false
    const at = zonedTime(today, this.minutesOf(p.autoConfirmation.time), this.deps.timeZone).getTime()
    const late = now.getTime() - at
    return late >= 0 && late <= CATCH_UP_WINDOW_MS
  }

  /** Próximo envio da profissional (agora, se estiver pendente) */
  private nextRunOf(p: AutoProfessional, now: Date): Date | null {
    if (!p.active || !p.autoConfirmation.enabled) return null
    if (this.isDue(p, now)) return now
    const id = String(p.id)
    const minutes = this.minutesOf(p.autoConfirmation.time)
    const today = localParts(now, this.deps.timeZone).date
    for (let i = 0; i < 8; i++) {
      const day = addDays(today, i)
      if (!this.isRunDay(day)) continue
      if (i === 0 && (this.state.lastAutoRunByProfessional[id] === day || this.skipToday[id] === day)) continue
      const at = zonedTime(day, minutes, this.deps.timeZone)
      if (at > now) return at
    }
    return null
  }

  // ---------------------------------------------------------------- envio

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
    this.log.info(
      { trigger, dryRun, professionalIds, targetDate: batch.targetDate, total: batch.items.length },
      'Iniciando envio de confirmações',
    )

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

  // ---------------------------------------------------------------- utilidades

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
      return {
        sent: s.sent ?? {},
        lastAutoRunByProfessional: s.lastAutoRunByProfessional ?? {},
        lastRun: s.lastRun ?? null,
      }
    } catch {
      return { sent: {}, lastAutoRunByProfessional: {}, lastRun: null }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.deps.statePath), { recursive: true })
    const tmp = `${this.deps.statePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state, null, 2))
    renameSync(tmp, this.deps.statePath)
  }
}
