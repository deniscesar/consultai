import { z } from 'zod'

/**
 * Configurações do whatsapp-service editáveis pelo painel.
 *
 * Variáveis disponíveis nos textos:
 *  - confirmation: {nome}, {profissional}, {clinica}, {data}
 *  - rescheduled:  {data}
 *  - billing:      {nome}, {valor}, {vencimento}, {dias}, {clinica}, {profissional}, {recebedor}
 */

const text = (max = 1000) => z.string().trim().min(1).max(max)

export const whatsappSettingsSchema = z.object({
  /** Nome da clínica: rodapé das mensagens e {clinica} quando o envio não informa */
  clinicName: z.string().trim().min(1).max(60),
  /** Intervalo mínimo entre pedidos de confirmação enviados (segundos). Respostas ao paciente não esperam. */
  sendIntervalSeconds: z.number().int().min(60, 'Mínimo de 60 segundos').max(600),
  messages: z.object({
    confirmation: text(),
    confirmed: text(),
    cancelled: text(),
    rescheduleOptions: text(),
    rescheduled: text(),
    noSlots: text(),
    slotTaken: text(),
    appointmentCancelled: text(),
    failure: text(),
    rescheduleManual: text(),
    /** Cobrança (disparo manual, com botões de Pix da profissional que cobra) */
    billing: text(),
  }),
})

export type WhatsAppSettings = z.infer<typeof whatsappSettingsSchema>

export function defaultWhatsAppSettings(sendIntervalMs: number): WhatsAppSettings {
  return {
    clinicName: 'Consultai',
    sendIntervalSeconds: Math.min(600, Math.max(60, Math.round(sendIntervalMs / 1000))),
    messages: {
      confirmation: [
        'Olá, *{nome}*! 👋',
        '',
        'Passando para lembrar da sua consulta com *{profissional}* na *{clinica}*:',
        '',
        '📅 {data}',
        '',
        'Você confirma sua presença?',
      ].join('\n'),
      confirmed: 'Obrigado! Sua consulta está *confirmada*. Até lá! 😊',
      cancelled: 'Sua consulta foi *cancelada*. Se quiser agendar outro horário, é só nos chamar por aqui.',
      rescheduleOptions: 'Sem problemas! 😊 Escolha um dos horários disponíveis para remarcar sua consulta:',
      rescheduled: 'Pronto! ✅ Sua consulta foi *remarcada* para:\n\n📅 {data}\n\nAté lá! 😊',
      noSlots:
        'No momento não encontrei horários disponíveis nos próximos dias. 😕 Nossa equipe vai entrar em contato para remarcar sua consulta.',
      slotTaken: 'Esse horário acabou de ser ocupado. 😕 Veja outras opções:',
      appointmentCancelled:
        'Essa consulta já foi *cancelada*, por isso não consigo remarcá-la por aqui. Se quiser agendar um novo horário, é só nos chamar. 😊',
      failure:
        'Recebemos sua resposta, mas não consegui registrá-la agora. Nossa equipe vai verificar e entrar em contato. 🙏',
      rescheduleManual: 'Certo! Nossa equipe vai entrar em contato em breve para *remarcar* sua consulta. 🗓️',
      billing: [
        'Olá, *{nome}*! 👋',
        '',
        'Consta em aberto na *{clinica}* o valor de *{valor}*, com vencimento em {vencimento}.',
        '',
        'Você pode pagar pelo Pix de *{recebedor}*: toque no botão abaixo para copiar a chave. 💚',
        '',
        'Se já pagou, por favor desconsidere esta mensagem. Qualquer dúvida, é só responder por aqui.',
      ].join('\n'),
    },
  }
}
