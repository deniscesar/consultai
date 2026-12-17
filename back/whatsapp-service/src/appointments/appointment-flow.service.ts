import { EventEmitter } from 'node:events'
import type { Logger } from 'pino'
import { AppointmentCancelledError, SlotTakenError, type SchedulingClient } from '../scheduling/scheduling.client.js'
import {
  renderTemplate,
  buildAppointmentConfirmation,
  buildSlotOptions,
  formatWhen,
  isMoreOptionsReply,
  parseButtonId,
  parseTextReply,
  type AppointmentConfirmationParams,
  type ConfirmationAction,
} from '../templates/appointment-confirmation.js'
import type { WhatsAppSettings } from '../settings.js'
import type { IncomingMessage, SentMessage, WhatsAppService } from '../whatsapp/whatsapp.service.js'

export interface AppointmentReply {
  appointmentId: string
  action: ConfirmationAction
  phone: string | null
  /** 'button' = clicou no botão; 'text' = respondeu por escrito */
  via: 'button' | 'text'
  messageId: string
  receivedAt: Date
}

export interface AppointmentRescheduled {
  appointmentId: string
  start: Date
  phone: string | null
}

interface RescheduleState {
  appointmentId: string
  /** Início da última opção oferecida (para "outros") */
  lastOffered: Date
}

/** Limite de itens guardados em memória por mapa */
const MAX_PENDING = 5000

/**
 * Conversa de confirmação de consulta pelo WhatsApp:
 *  - envia o pedido de confirmação com os botões Confirmar / Reagendar / Cancelar;
 *  - Confirmar e Cancelar atualizam a consulta no sistema de agendamentos;
 *  - Reagendar oferece horários livres (3 por vez; "outros" mostra mais) e remarca
 *    quando o paciente escolhe um.
 *
 * Sem `scheduling` configurado, só registra as respostas (evento 'reply') e avisa
 * que a equipe vai entrar em contato para remarcar.
 *
 * Eventos: 'reply' (AppointmentReply), 'rescheduled' (AppointmentRescheduled)
 *
 * O estado da conversa fica em memória; quando houver banco de dados, deve ir para lá.
 */
export class AppointmentConfirmationService extends EventEmitter {
  /** telefone -> consulta aguardando resposta à confirmação */
  private readonly pendingByPhone = new Map<string, string>()
  /** id da mensagem enviada -> consulta (respostas citando a mensagem) */
  private readonly pendingByMessageId = new Map<string, string>()
  /** telefone -> remarcação em andamento */
  private readonly rescheduleByPhone = new Map<string, RescheduleState>()
  private readonly log: Logger

  constructor(
    private readonly whatsapp: WhatsAppService,
    private readonly scheduling: SchedulingClient | null,
    logger: Logger,
    private readonly timeZone: string,
    /** Textos atuais (editáveis pelo painel) */
    private readonly settings: () => WhatsAppSettings,
  ) {
    super()
    this.log = logger.child({ module: 'appointment-flow' })
    whatsapp.on('message', (msg: IncomingMessage) => {
      this.handleMessage(msg).catch((err) => this.log.error({ err }, 'Erro ao tratar resposta'))
    })
  }

  async send(params: AppointmentConfirmationParams): Promise<SentMessage> {
    const sent = await this.whatsapp.sendReplyButtons(params.phone, buildAppointmentConfirmation(params, this.timeZone, this.settings()), {
      bulk: true,
    })
    const phone = sent.jid.split('@')[0]!
    this.remember(this.pendingByPhone, phone, params.appointmentId)
    this.remember(this.pendingByMessageId, sent.id, params.appointmentId)
    this.log.info({ appointmentId: params.appointmentId, messageId: sent.id }, 'Confirmação enviada')
    return sent
  }

  // ---------------------------------------------------------------- respostas

  private async handleMessage(msg: IncomingMessage): Promise<void> {
    const button = msg.buttonId ? parseButtonId(msg.buttonId) : null
    if (button?.type === 'action') return this.handleAction(msg, button.appointmentId, button.action, 'button')
    if (button?.type === 'slot') return this.handleSlotChoice(msg, button.appointmentId, button.start)
    if (button) return

    // respostas digitadas
    const reschedule = msg.phone ? this.rescheduleByPhone.get(msg.phone) : undefined
    if (reschedule && isMoreOptionsReply(msg.text)) {
      return this.offerSlots(msg, reschedule.appointmentId, reschedule.lastOffered)
    }

    const action = parseTextReply(msg.text)
    const appointmentId =
      (msg.quotedId && this.pendingByMessageId.get(msg.quotedId)) || (msg.phone && this.pendingByPhone.get(msg.phone))
    // resposta digitada só vale se houver confirmação pendente para esse paciente
    if (action && appointmentId) return this.handleAction(msg, appointmentId, action, 'text')
  }

  private async handleAction(
    msg: IncomingMessage,
    appointmentId: string,
    action: ConfirmationAction,
    via: AppointmentReply['via'],
  ): Promise<void> {
    if (msg.phone) this.pendingByPhone.delete(msg.phone)
    const reply: AppointmentReply = {
      appointmentId,
      action,
      phone: msg.phone,
      via,
      messageId: msg.id,
      receivedAt: msg.timestamp,
    }
    this.log.info(reply, 'Resposta de confirmação recebida')
    this.emit('reply', reply)

    if (action === 'reschedule') {
      if (!this.scheduling) return this.reply(msg, this.texts.rescheduleManual)
      return this.offerSlots(msg, appointmentId)
    }

    try {
      if (action === 'confirm') await this.scheduling?.confirm(appointmentId)
      if (action === 'cancel') await this.scheduling?.cancel(appointmentId)
    } catch (err) {
      this.log.error({ err, appointmentId, action }, 'Falha ao atualizar a consulta')
      return this.reply(msg, this.texts.failure)
    }
    if (msg.phone) this.rescheduleByPhone.delete(msg.phone)
    await this.reply(msg, action === 'confirm' ? this.texts.confirmed : this.texts.cancelled)
  }

  /**
   * Envia até 3 horários livres como botões.
   * @param after só horários em dias depois deste ("outros")
   */
  private async offerSlots(msg: IncomingMessage, id: string, after?: Date, intro?: string): Promise<void> {
    if (!this.scheduling) return

    let slots
    try {
      slots = await this.scheduling.availableSlots(id, after)
    } catch (err) {
      if (err instanceof AppointmentCancelledError) {
        if (msg.phone) this.rescheduleByPhone.delete(msg.phone)
        return this.reply(msg, this.texts.appointmentCancelled)
      }
      this.log.error({ err, appointmentId: id }, 'Falha ao buscar horários livres')
      return this.reply(msg, this.texts.failure)
    }

    if (slots.length === 0) {
      if (msg.phone) this.rescheduleByPhone.delete(msg.phone)
      return this.reply(msg, this.texts.noSlots)
    }

    await this.whatsapp.sendReplyButtons(msg.jid, buildSlotOptions(id, slots, this.timeZone, intro ?? this.texts.rescheduleOptions))
    if (msg.phone) this.remember(this.rescheduleByPhone, msg.phone, { appointmentId: id, lastOffered: slots.at(-1)!.start })
  }

  private async handleSlotChoice(msg: IncomingMessage, appointmentId: string, start: Date): Promise<void> {
    if (!this.scheduling) return
    try {
      await this.scheduling.reschedule(appointmentId, start)
    } catch (err) {
      if (err instanceof AppointmentCancelledError) {
        if (msg.phone) this.rescheduleByPhone.delete(msg.phone)
        return this.reply(msg, this.texts.appointmentCancelled)
      }
      if (err instanceof SlotTakenError) {
        this.log.info({ appointmentId, start }, 'Horário escolhido não está mais livre')
        return this.offerSlots(msg, appointmentId, undefined, this.texts.slotTaken)
      }
      this.log.error({ err, appointmentId, start }, 'Falha ao remarcar')
      return this.reply(msg, this.texts.failure)
    }

    if (msg.phone) {
      this.rescheduleByPhone.delete(msg.phone)
      this.pendingByPhone.delete(msg.phone)
    }
    const event: AppointmentRescheduled = { appointmentId, start, phone: msg.phone }
    this.log.info(event, 'Consulta remarcada pelo paciente')
    this.emit('rescheduled', event)
    await this.reply(msg, renderTemplate(this.texts.rescheduled, { data: formatWhen(start, this.timeZone) }))
  }

  // ---------------------------------------------------------------- internos

  private get texts(): WhatsAppSettings['messages'] {
    return this.settings().messages
  }

  private async reply(msg: IncomingMessage, text: string): Promise<void> {
    await this.whatsapp.send(msg.jid, { text })
  }

  private remember<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key)
    map.set(key, value)
    if (map.size > MAX_PENDING) map.delete(map.keys().next().value!)
  }
}
