/**
 * Interface comum para sistemas de agendamento. O Simples Dental é uma
 * implementação; outro sistema pode ser plugado sem mudar o resto do serviço.
 */

export type AppointmentStatus = 'scheduled' | 'confirmed' | 'cancelled' | 'reschedule_requested' | 'unknown'

export interface Appointment {
  /** Id da consulta no sistema de origem (vai nos botões do WhatsApp como appointmentId) */
  id: string
  patient: {
    /** Id do paciente no sistema de origem, quando a listagem informa */
    id: string | null
    name: string
    /** Telefone celular, como cadastrado (null quando a listagem não traz) */
    phone: string | null
    birthDate: Date | null
  }
  professional: {
    id: string
    name: string
    /** Nome para mensagens, com Dr./Dra. quando o sexo é conhecido */
    displayName?: string
  } | null
  /** Sala/cadeira */
  room: string | null
  start: Date
  end: Date | null
  status: AppointmentStatus
  /** Status original do sistema de origem, para diagnóstico */
  sourceStatus: string | number | null
  /**
   * Se o paciente e a consulta permitem envio de confirmação.
   * null quando a origem não informa (ex.: listagem resumida).
   */
  confirmationAllowed: boolean | null
}

export interface SchedulingProvider {
  /** Consultas com início entre `from` e `to` */
  /** @param professionalIds sobrepõe as profissionais configuradas (ex.: escolha no painel) */
  listAppointments(from: Date, to: Date, opts?: { professionalIds?: string[] }): Promise<Appointment[]>
  getAppointment(id: string): Promise<Appointment | null>
  confirm(id: string): Promise<void>
  cancel(id: string, reason?: string): Promise<void>
  /** Muda o início da consulta (mantém duração, sala e profissional) e a marca como confirmada */
  reschedule(id: string, start: Date): Promise<void>
  /**
   * Períodos em que o profissional NÃO pode atender: consultas não canceladas
   * e compromissos/bloqueios da agenda.
   */
  listBusy(professionalId: string, from: Date, to: Date): Promise<BusyInterval[]>
}

export interface BusyInterval {
  start: Date
  end: Date
  /** Origem, para diagnóstico: consulta ou compromisso */
  kind: 'appointment' | 'commitment'
  /** Id da consulta/compromisso na origem */
  sourceId: string
  /** Bloqueia o dia inteiro (no fuso da clínica) */
  allDay?: boolean
  /** Descrição do compromisso (ex.: "Recesso", "Curso") */
  description?: string
}

export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`${what} ainda não implementado: falta o endpoint do sistema de agendamento`)
  }
}
