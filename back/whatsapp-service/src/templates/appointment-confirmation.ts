import type { ReplyButtonsOptions } from 'baileys'
import type { WhatsAppSettings } from '../settings.js'

/**
 * Mensagens do fluxo de confirmação de consulta e leitura das respostas.
 * Só montagem de texto/botões — sem envio nem chamadas externas.
 */

export type ConfirmationAction = 'confirm' | 'reschedule' | 'cancel'

export interface AppointmentConfirmationParams {
  /** Id da consulta no sistema; volta no clique do botão */
  appointmentId: string
  phone: string
  patientName: string
  /** Data/hora da consulta */
  dateTime: Date
  professional?: string
  clinicName?: string
}

export interface SlotOption {
  start: Date
  end: Date
}

// --------------------------------------------------------------- textos

const BUTTONS: { action: ConfirmationAction; label: string }[] = [
  { action: 'confirm', label: '✅ Confirmar' },
  { action: 'reschedule', label: '🔄 Reagendar' },
  { action: 'cancel', label: '❌ Cancelar' },
]

/** Substitui {variavel} no texto; variáveis vazias removem o trecho " com *{x}*" */
export function renderTemplate(template: string, vars: Record<string, string | undefined>): string {
  let out = template
  // " com *{profissional}*" some inteiro quando a variável está vazia
  out = out.replace(/\s+(com|na|no|em)\s+\*\{(\w+)\}\*/g, (m, _w, name: string) => (vars[name] ? m : ''))
  return out.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? (vars[name] ?? '') : m))
}

/**
 * "Sexta-feira, 18/12/2026 às 14:30" — data e hora juntas e sem formatação,
 * para o celular reconhecer e oferecer "Criar evento" no calendário.
 */
export function formatWhen(date: Date, timeZone: string): string {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { timeZone, ...o }).format(date)
  const weekday = fmt({ weekday: 'long' })
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${fmt({ day: '2-digit', month: '2-digit', year: 'numeric' })} às ${fmt({ hour: '2-digit', minute: '2-digit' })}`
}

/** "Ter 22/12 às 13:00" — cabe no limite de 20 caracteres do botão */
function formatSlotButton(date: Date, timeZone: string): string {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { timeZone, ...o }).format(date)
  const wd = fmt({ weekday: 'short' }).replace('.', '')
  return `${wd.charAt(0).toUpperCase()}${wd.slice(1)} ${fmt({ day: '2-digit', month: '2-digit' })} às ${fmt({ hour: '2-digit', minute: '2-digit' })}`
}

export function buildAppointmentConfirmation(
  p: AppointmentConfirmationParams,
  timeZone: string,
  settings: WhatsAppSettings,
): ReplyButtonsOptions {
  const clinic = p.clinicName ?? settings.clinicName
  const body = renderTemplate(settings.messages.confirmation, {
    nome: p.patientName.trim().split(/\s+/)[0],
    profissional: p.professional,
    clinica: clinic,
    data: formatWhen(p.dateTime, timeZone),
  })
  return {
    body,
    footer: clinic,
    buttons: BUTTONS.map((b) => ({ id: actionButtonId(b.action, p.appointmentId), text: b.label })),
  }
}

/** Até 3 horários como botões; "outros" por texto para ver mais */
export function buildSlotOptions(
  appointmentId: string,
  slots: SlotOption[],
  timeZone: string,
  intro: string,
): ReplyButtonsOptions {
  return {
    body: intro,
    footer: 'Nenhum serve? Responda OUTROS',
    buttons: slots.slice(0, 3).map((s) => ({
      id: slotButtonId(appointmentId, s.start),
      text: formatSlotButton(s.start, timeZone),
    })),
  }
}

// --------------------------------------------------------------- ids dos botões

export type ButtonAction =
  | { type: 'action'; action: ConfirmationAction; appointmentId: string }
  | { type: 'slot'; appointmentId: string; start: Date }

function actionButtonId(action: ConfirmationAction, appointmentId: string): string {
  return `appt:${action}:${appointmentId}`
}

function slotButtonId(appointmentId: string, start: Date): string {
  return `slot:${appointmentId}:${start.getTime()}`
}

export function parseButtonId(id: string): ButtonAction | null {
  const [prefix, a, b] = id.split(':')
  if (prefix === 'appt' && b && (a === 'confirm' || a === 'reschedule' || a === 'cancel')) {
    return { type: 'action', action: a, appointmentId: b }
  }
  if (prefix === 'slot' && a && b && /^\d+$/.test(b)) {
    return { type: 'slot', appointmentId: a, start: new Date(Number(b)) }
  }
  return null
}

// --------------------------------------------------------------- respostas digitadas

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

/** Interpreta respostas digitadas: "1", "confirmo", "quero remarcar", "cancelar"… */
export function parseTextReply(text: string): ConfirmationAction | null {
  const t = normalize(text)
  if (/^1$/.test(t)) return 'confirm'
  if (/^2$/.test(t)) return 'reschedule'
  if (/^3$/.test(t)) return 'cancel'
  // cancelar/remarcar antes de confirmar: "não vou poder, quero cancelar"
  if (/\bcancel/.test(t)) return 'cancel'
  if (/\b(reagend|remarc)/.test(t)) return 'reschedule'
  // "não confirmo", "não posso" etc. ficam para a recepção tratar
  if (/\bnao\b/.test(t)) return null
  if (/\bconfirm/.test(t) || /^(sim|ok|certo|confirmado)\b/.test(t)) return 'confirm'
  return null
}

/** "outros", "mais opções", "nenhum serve"… */
export function isMoreOptionsReply(text: string): boolean {
  return /\b(outr[oa]s?|mais|nenhum|nenhuma)\b/.test(normalize(text))
}
