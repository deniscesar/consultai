/**
 * Chamadas ao api-gateway. A sessão vai num cookie HttpOnly (o JavaScript não
 * tem acesso a ele) e toda chamada que altera algo leva o header x-consultai.
 */

export class ApiError extends Error {
  status: number
  details?: Record<string, string[]>

  constructor(status: number, message: string, details?: Record<string, string[]>) {
    super(message)
    this.status = status
    this.details = details
  }
}

/** Disparado quando a sessão expira, para voltar à tela de login */
export const SESSION_EXPIRED_EVENT = 'consultai:session-expired'

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      ...(method !== 'GET' && { 'x-consultai': '1' }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  const text = await res.text()
  let data: unknown
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    data = { error: text }
  }

  if (!res.ok) {
    const err = (data ?? {}) as { error?: string; details?: Record<string, string[]> }
    if (res.status === 401 && path !== '/api/auth/login') {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
    }
    throw new ApiError(res.status, err.error ?? `Erro ${res.status}`, err.details)
  }
  return data as T
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
}

// ---------------------------------------------------------------- tipos da API

export interface Me {
  username: string
  expiresAt: number
}

export interface ServicesHealth {
  whatsapp: boolean
  scheduling: boolean
}

export type WhatsAppConnection = 'disconnected' | 'connecting' | 'waiting_qr' | 'connected' | 'stopped'

export interface WhatsAppStatus {
  status: WhatsAppConnection
  /** QR code em data URL (PNG) quando aguardando leitura */
  qr: string | null
  phone: string | null
}

export interface SchedulingSession {
  company: { id: number; name: string }
  professional: { id: number; name: string; role: string }
}

export interface SchedulingSettings {
  workHours: string
  slotStepMinutes: number
  searchDays: number
  extraHolidays: string[]
  professionals: Professional[]
}

export interface Professional {
  id: number
  name: string
  active: boolean
  autoConfirmation: { enabled: boolean; time: string }
  /** Opções de remarcação desta profissional */
  rescheduling: { slotStepMinutes: number; searchDays: number }
  /** Chave Pix de recebimento (null = não cadastrada) */
  pix: {
    keyType: 'cpf' | 'cnpj' | 'email' | 'phone' | 'random'
    key: string
    /** até 25 caracteres */
    receiverName: string
    /** até 15 caracteres */
    city: string
  } | null
}

export interface WhatsAppSettings {
  clinicName: string
  sendIntervalSeconds: number
  messages: {
    confirmation: string
    confirmed: string
    cancelled: string
    rescheduleOptions: string
    rescheduled: string
    noSlots: string
    slotTaken: string
    appointmentCancelled: string
    failure: string
    rescheduleManual: string
    billing: string
  }
}

export interface SettingsResponse<T> {
  settings: T
  defaults: T
}

export interface LogEntry {
  time: number
  level: number
  msg: string
  service: string
  [key: string]: unknown
}

export interface LogsResponse {
  entries: LogEntry[]
  unavailable: string[]
}

export type ConfirmationResult = 'sent' | 'would_send' | 'already_sent' | 'skipped' | 'failed'

export interface ConfirmationRunReport {
  runAt: string
  trigger: 'auto' | 'manual'
  dryRun: boolean
  runDate: string
  targetDate: string
  professionalIds: string[] | null
  counts: Record<ConfirmationResult, number>
  items: {
    appointmentId: string
    patientName: string
    professionalName: string | null
    start: string
    phoneEnd: string | null
    result: ConfirmationResult
    reason?: string
  }[]
  error?: string
}

export interface AutoConfirmationProfessional {
  id: string
  name: string
  active: boolean
  /** ativa e com envio automático ligado */
  enabled: boolean
  time: string
  nextRunAt: string | null
  lastAutoRunDate: string | null
}

export interface ConfirmationsStatus {
  running: boolean
  configError: string | null
  professionals: AutoConfirmationProfessional[]
  progress: {
    trigger: 'auto' | 'manual'
    targetDate: string
    professionalIds: string[] | null
    total: number
    done: number
    counts: Record<ConfirmationResult, number>
  } | null
  lastRun: ConfirmationRunReport | null
}
