import type { Logger } from 'pino'
import type { AvailabilityService } from '../availability/availability.service.js'
import { addDays, localParts, zonedTime, type LocalDate } from '../availability/time.js'
import type { Appointment, SchedulingProvider } from '../providers/types.js'

export interface BatchItem {
  appointmentId: string
  start: Date
  patientName: string
  phone: string | null
  professionalName: string | null
  /** true = deve receber a confirmação */
  eligible: boolean
  /** Por que não vai receber (quando eligible = false) */
  reason?: string
}

export interface ConfirmationBatch {
  /** Dia em que o envio acontece */
  runDate: LocalDate
  /** Dia das consultas a confirmar (próximo dia útil) */
  targetDate: LocalDate
  /** Profissionais escolhidas; null = as ativas da configuração */
  professionalIds: string[] | null
  items: BatchItem[]
}

/** Único status do Simples Dental que recebe confirmação: 0 = Agendada */
const SD_AGENDADA = 0

const STATUS_NAME: Record<number, string> = {
  1: 'Já confirmada',
  2: 'Em atendimento',
  3: 'Finalizada',
  4: 'Paciente aguardando',
  7: 'Falta',
  5: 'Cancelada pelo profissional',
  6: 'Cancelada pelo paciente',
}

function notScheduledReason(sourceStatus: Appointment['sourceStatus']): string {
  return STATUS_NAME[Number(sourceStatus)] ?? `Status ${String(sourceStatus)} (só "Agendada" recebe)`
}

/** Quantas consultas detalhar em paralelo no Simples Dental */
const CONCURRENCY = 3

/**
 * Monta a lista de consultas que devem receber confirmação: as do próximo dia
 * útil depois de `runDate` (sexta → segunda), só com status 0 (Agendada) e com celular.
 */
export class ConfirmationBatchService {
  private readonly log: Logger

  constructor(
    private readonly provider: SchedulingProvider,
    private readonly availability: AvailabilityService,
    private readonly timeZone: string,
    logger: Logger,
  ) {
    this.log = logger.child({ module: 'confirmation-batch' })
  }

  async build({
    runDate,
    professionalIds,
  }: {
    runDate?: LocalDate
    /** Só estas profissionais; vazio = as ativas da configuração */
    professionalIds?: string[]
  }): Promise<ConfirmationBatch> {
    const run = runDate ?? localParts(new Date(), this.timeZone).date
    const target = this.availability.nextBusinessDay(run)
    const from = zonedTime(target, 0, this.timeZone)
    const to = zonedTime(addDays(target, 1), 0, this.timeZone)

    const list = await this.provider.listAppointments(from, to, { professionalIds })
    const items: BatchItem[] = []

    // detalha (para obter o celular) só as que podem receber
    const queue = [...list]
    const worker = async () => {
      for (let a = queue.shift(); a; a = queue.shift()) items.push(await this.toItem(a))
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))

    items.sort((a, b) => a.start.getTime() - b.start.getTime())
    this.log.info(
      { runDate: run, targetDate: target, professionalIds, total: items.length, eligible: items.filter((i) => i.eligible).length },
      'Lote de confirmações montado',
    )
    return { runDate: run, targetDate: target, professionalIds: professionalIds?.length ? professionalIds : null, items }
  }

  private async toItem(a: Appointment): Promise<BatchItem> {
    const base = {
      appointmentId: a.id,
      start: a.start,
      patientName: a.patient.name,
      phone: null,
      professionalName: a.professional?.displayName ?? a.professional?.name ?? null,
    }
    if (a.sourceStatus !== SD_AGENDADA) return { ...base, eligible: false, reason: notScheduledReason(a.sourceStatus) }

    let detail: Appointment | null
    try {
      detail = await this.provider.getAppointment(a.id)
    } catch (err) {
      this.log.error({ err, appointmentId: a.id }, 'Falha ao buscar detalhes da consulta')
      return { ...base, eligible: false, reason: 'Erro ao consultar o Simples Dental' }
    }
    if (!detail) return { ...base, eligible: false, reason: 'Consulta não encontrada' }

    const item = {
      ...base,
      phone: detail.patient.phone,
      professionalName: detail.professional?.displayName ?? base.professionalName,
    }
    // o detalhe também considera consulta excluída: confere de novo
    if (detail.sourceStatus !== SD_AGENDADA || detail.status !== 'scheduled') {
      return { ...item, eligible: false, reason: detail.status === 'cancelled' ? 'Cancelada' : notScheduledReason(detail.sourceStatus) }
    }
    if (!detail.patient.phone) return { ...item, eligible: false, reason: 'Paciente sem celular cadastrado' }
    return { ...item, eligible: true }
  }
}
