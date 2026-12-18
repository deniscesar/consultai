/**
 * Cliente HTTP do scheduling-service (integração com o sistema de agendamentos).
 */

export class SlotTakenError extends Error {}
export class AppointmentCancelledError extends Error {}

export interface Slot {
  start: Date
  end: Date
}

export interface ConfirmationBatch {
  runDate: string
  targetDate: string
  professionalIds: string[] | null
  items: {
    appointmentId: string
    start: Date
    patientName: string
    phone: string | null
    professionalName: string | null
    eligible: boolean
    reason?: string
  }[]
}

export interface AutoProfessional {
  id: number
  name: string
  active: boolean
  autoConfirmation: { enabled: boolean; time: string }
  /** Chave Pix de recebimento (chave já normalizada) */
  pix?: { keyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random'; key: string; receiverName: string; city: string } | null
}

export class SchedulingClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  confirm(appointmentId: string): Promise<void> {
    return this.call('POST', `/appointments/${encodeURIComponent(appointmentId)}/confirm`)
  }

  cancel(appointmentId: string): Promise<void> {
    return this.call('POST', `/appointments/${encodeURIComponent(appointmentId)}/cancel`, {})
  }

  /** Consultas do próximo dia útil depois de `runDate` que devem receber confirmação */
  async confirmationBatch(runDate: string, professionalIds?: string[]): Promise<ConfirmationBatch> {
    const query = new URLSearchParams({ runDate })
    if (professionalIds?.length) query.set('professionalIds', professionalIds.join(','))
    const data = await this.call<ConfirmationBatch & { items: { start: string }[] }>('GET', `/confirmations/batch?${query}`)
    return { ...data, items: data.items.map((i) => ({ ...i, start: new Date(i.start) })) } as ConfirmationBatch
  }

  /** Profissionais cadastradas no painel, com a configuração de envio automático de cada uma */
  async professionals(): Promise<AutoProfessional[]> {
    const data = await this.call<{ settings: { professionals: AutoProfessional[] } }>('GET', '/settings')
    return data.settings.professionals
  }

  async availableSlots(appointmentId: string, after?: Date, limit = 3): Promise<Slot[]> {
    const query = new URLSearchParams({ limit: String(limit) })
    if (after) query.set('after', after.toISOString())
    const data = await this.call<{ slots: { start: string; end: string }[] }>(
      'GET',
      `/appointments/${encodeURIComponent(appointmentId)}/available-slots?${query}`,
    )
    return data.slots.map((s) => ({ start: new Date(s.start), end: new Date(s.end) }))
  }

  /** Lança SlotTakenError se o horário não estiver mais livre */
  async reschedule(appointmentId: string, start: Date): Promise<void> {
    await this.call('POST', `/appointments/${encodeURIComponent(appointmentId)}/reschedule`, {
      start: start.toISOString(),
    })
  }

  private async call<T = void>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(new URL(path, this.baseUrl), {
      method,
      headers: {
        'x-api-key': this.apiKey,
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    })
    if (res.status === 409) throw new SlotTakenError(await res.text())
    if (res.status === 422) throw new AppointmentCancelledError(await res.text())
    if (!res.ok) throw new Error(`scheduling-service ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`)
    const text = await res.text()
    return (text ? JSON.parse(text) : undefined) as T
  }
}
