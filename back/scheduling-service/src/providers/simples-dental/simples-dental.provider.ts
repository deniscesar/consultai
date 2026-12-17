import type { Appointment, AppointmentStatus, BusyInterval, SchedulingProvider } from '../types.js'
import { SimplesDentalError, type SimplesDentalClient } from './client.js'

/** Item de GET /consultas?minimal=true */
interface SdConsulta {
  id: number
  /** Início, em UTC */
  data: string
  /** Duração em minutos */
  tempoEstimado?: number
  status: number
  nomePaciente?: string
  nomeProfissional?: string
  paciente?: { id?: number; nome?: string; dtNascimento?: string }
  profissional?: { id: number; nome: string }
  cadeira?: { id: number; nome: string }
}

/** Item de GET /compromissos?minimal=true (horários bloqueados na agenda) */
interface SdCompromisso {
  id: number
  dataInicial: string
  dataFinal: string
  descricao?: string
  diaInteiro?: boolean
  /** true = o horário continua disponível para atendimento */
  disponivelAtendimento?: boolean
  blocked?: boolean
  profissional?: { id: number }
}

/** GET /consultas/:id (só os campos usados) */
interface SdConsultaDetalhe extends SdConsulta {
  excluido?: boolean
  reagendado?: boolean
  /** A consulta está marcada para receber mensagem de confirmação */
  enviarMensagemConfirmacao?: boolean
  enviarConfirmacao?: boolean
  confirmacaoEnviada?: boolean
  profissional?: { id: number; nome: string; sexo?: string }
  paciente?: SdConsulta['paciente'] & {
    celular?: string | null
    ddi?: number | null
    /** O paciente aceita receber confirmação de consulta */
    enviarConfirmacaoConsulta?: boolean
  }
}

/** "35999990000" + ddi 55 -> "5535999990000" */
function phoneWithCountry(celular: string | null | undefined, ddi: number | null | undefined): string | null {
  const digits = (celular ?? '').replace(/\D/g, '')
  if (!digits) return null
  const country = String(ddi ?? 55)
  return digits.startsWith(country) && digits.length > 11 ? digits : `${country}${digits}`
}

/** Códigos de status do Simples Dental já identificados */
const SD_STATUS = {
  AGENDADA: 0,
  CONFIRMADA: 1,
  EM_ATENDIMENTO: 2,
  FINALIZADA: 3,
  PACIENTE_AGUARDANDO: 4,
  CANCELADA_PROFISSIONAL: 5,
  /** Usado quando o paciente cancela pelo WhatsApp */
  CANCELADA_PACIENTE: 6,
  FALTA: 7,
} as const

/**
 * Status numérico do Simples Dental -> status do Consultai.
 * 2, 3, 4 e 7 (em atendimento, finalizada, aguardando, falta) ficam como "unknown":
 * não recebem confirmação nem são remarcados; o painel mostra o nome pelo código.
 */
const CANCELLED: ReadonlySet<number> = new Set([SD_STATUS.CANCELADA_PROFISSIONAL, SD_STATUS.CANCELADA_PACIENTE])

const STATUS_MAP: Record<number, AppointmentStatus> = {
  [SD_STATUS.AGENDADA]: 'scheduled',
  [SD_STATUS.CONFIRMADA]: 'confirmed',
  [SD_STATUS.CANCELADA_PROFISSIONAL]: 'cancelled',
  [SD_STATUS.CANCELADA_PACIENTE]: 'cancelled',
}

function toAppointment(c: SdConsulta): Appointment {
  const start = new Date(c.data)
  const professional = c.profissional ?? null
  return {
    id: String(c.id),
    patient: {
      id: c.paciente?.id != null ? String(c.paciente.id) : null,
      name: c.paciente?.nome ?? c.nomePaciente ?? '',
      phone: null, // a listagem minimal não traz telefone
      birthDate: c.paciente?.dtNascimento ? new Date(c.paciente.dtNascimento) : null,
    },
    professional: professional ? { id: String(professional.id), name: professional.nome } : null,
    room: c.cadeira?.nome ?? null,
    start,
    end: c.tempoEstimado ? new Date(start.getTime() + c.tempoEstimado * 60_000) : null,
    status: STATUS_MAP[c.status] ?? 'unknown',
    sourceStatus: c.status,
    confirmationAllowed: null,
  }
}

function detailToAppointment(c: SdConsultaDetalhe): Appointment {
  const base = toAppointment(c)
  const p = c.paciente
  const prof = c.profissional
  const title = prof?.sexo === 'F' ? 'Dra. ' : prof?.sexo === 'M' ? 'Dr. ' : ''
  return {
    ...base,
    professional: base.professional && prof ? { ...base.professional, displayName: `${title}${prof.nome}` } : base.professional,
    patient: { ...base.patient, phone: phoneWithCountry(p?.celular, p?.ddi) },
    status: c.excluido ? 'cancelled' : base.status,
    confirmationAllowed:
      p?.enviarConfirmacaoConsulta !== false &&
      c.enviarMensagemConfirmacao !== false &&
      c.enviarConfirmacao !== false,
  }
}

/**
 * Implementação do SchedulingProvider para o Simples Dental.
 *
 * TODO: faltam os endpoints da API para cada operação. Para descobrir, use o
 * Simples Dental no navegador com o DevTools aberto (aba Network, filtro Fetch/XHR)
 * e anote método, URL, corpo e resposta de cada ação abaixo.
 */
export class SimplesDentalProvider implements SchedulingProvider {
  /**
   * @param professionalIds profissionais cuja agenda é consultada (lido a cada busca,
   *   para valer na hora quando o painel muda). null = o profissional do usuário
   *   logado; [] = nenhuma ativa (não lista nada).
   */
  constructor(
    private readonly client: SimplesDentalClient,
    private readonly professionalIds: () => number[] | null = () => null,
  ) {}

  /** GET /consultas?minimal=true&startDh=…&endDh=…&idsProfissional=… */
  async listAppointments(from: Date, to: Date, opts?: { professionalIds?: string[] }): Promise<Appointment[]> {
    const configured = opts?.professionalIds?.length ? opts.professionalIds.map(Number) : this.professionalIds()
    if (configured && configured.length === 0) return []
    const ids = configured ?? [(await this.client.getSession()).professional.id]

    const query = new URLSearchParams({
      minimal: 'true',
      startDh: from.toISOString(),
      endDh: to.toISOString(),
      idsProfissional: ids.join(','),
    })
    const data = await this.client.request<SdConsulta[]>('GET', `/consultas?${query}`)
    return data.map(toAppointment).sort((a, b) => a.start.getTime() - b.start.getTime())
  }

  /** GET /consultas/:id — traz o celular do paciente */
  async getAppointment(id: string): Promise<Appointment | null> {
    if (!/^\d+$/.test(id)) return null
    try {
      const data = await this.client.request<SdConsultaDetalhe>('GET', `/consultas/${id}`)
      return data ? detailToAppointment(data) : null
    } catch (err) {
      if (err instanceof SimplesDentalError && err.status === 404) return null
      throw err
    }
  }

  /** PUT /consultas/:id { status: 1 } */
  async confirm(id: string): Promise<void> {
    await this.setStatus(id, SD_STATUS.CONFIRMADA)
  }

  /**
   * PUT /consultas/:id { status: 6 }
   * O motivo ainda não é enviado ao Simples Dental (falta saber em que campo vai).
   */
  async cancel(id: string, _reason?: string): Promise<void> {
    await this.setStatus(id, SD_STATUS.CANCELADA_PACIENTE)
  }

  /**
   * PUT /consultas/:id com a consulta completa e a nova data, como faz o sistema web
   * ao mover uma consulta na agenda. A consulta passa a "confirmada", já que o
   * próprio paciente escolheu o novo horário.
   */
  async reschedule(id: string, start: Date): Promise<void> {
    if (!/^\d+$/.test(id)) throw new SimplesDentalError(`Id de consulta inválido: ${id}`, 404)
    const current = await this.client.request<Record<string, unknown>>('GET', `/consultas/${id}`)
    const body = toUpdateBody(current)
    body.data = start.toISOString()
    body.status = SD_STATUS.CONFIRMADA
    await this.client.request('PUT', `/consultas/${id}`, body)
  }

  /** Consultas não canceladas + compromissos que bloqueiam atendimento */
  async listBusy(professionalId: string, from: Date, to: Date): Promise<BusyInterval[]> {
    const query = new URLSearchParams({
      minimal: 'true',
      startDh: from.toISOString(),
      endDh: to.toISOString(),
      idsProfissional: professionalId,
    })
    const [consultas, compromissos] = await Promise.all([
      this.client.request<SdConsulta[]>('GET', `/consultas?${query}`),
      this.client.request<SdCompromisso[]>('GET', `/compromissos?${query}`),
    ])

    const busy: BusyInterval[] = []
    for (const c of consultas) {
      if (CANCELLED.has(c.status)) continue
      const start = new Date(c.data)
      busy.push({
        start,
        end: new Date(start.getTime() + (c.tempoEstimado || 30) * 60_000),
        kind: 'appointment',
        sourceId: String(c.id),
      })
    }
    for (const c of compromissos) {
      if (c.disponivelAtendimento) continue
      busy.push({
        start: new Date(c.dataInicial),
        end: new Date(c.dataFinal),
        kind: 'commitment',
        sourceId: String(c.id),
        allDay: c.diaInteiro === true,
        description: c.descricao?.trim() || undefined,
      })
    }
    return busy
  }

  private async setStatus(id: string, status: number): Promise<void> {
    if (!/^\d+$/.test(id)) throw new SimplesDentalError(`Id de consulta inválido: ${id}`, 404)
    await this.client.request('PUT', `/consultas/${id}`, { status })
  }
}

/**
 * Prepara a consulta lida em GET /consultas/:id para o PUT, no formato que o sistema
 * web envia: sem os campos "@id" e com profissional/cadeira apenas por id.
 */
function toUpdateBody(consulta: Record<string, unknown>): Record<string, unknown> {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip)
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => k !== '@id')
          .map(([k, val]) => [k, strip(val)]),
      )
    }
    return v
  }
  const body = strip(consulta) as Record<string, unknown>
  const idOnly = (v: unknown) => (v && typeof v === 'object' && 'id' in v ? { id: (v as { id: unknown }).id } : v)
  body.profissional = idOnly(body.profissional)
  body.cadeira = idOnly(body.cadeira)
  return body
}
