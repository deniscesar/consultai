import { timingSafeEqual } from 'node:crypto'
import Fastify from 'fastify'
import type { Logger } from 'pino'
import { z } from 'zod'
import type { AppointmentConfirmationService } from '../appointments/appointment-flow.service.js'
import { BillingInputError, BillingRunInProgressError, type BillingService } from '../billing/billing.service.js'
import { RunInProgressError, type ConfirmationScheduler } from '../confirmations/confirmation-scheduler.js'
import type { LogBuffer } from '../infra/logging.js'
import type { SettingsStore } from '../infra/settings-store.js'
import type { whatsappSettingsSchema } from '../settings.js'
import { WhatsAppError, type WhatsAppService } from '../whatsapp/whatsapp.service.js'

const sendSchema = z.object({
  phone: z.string().min(8),
  text: z.string().trim().min(1).max(4096),
})

const checkSchema = z.object({ phone: z.string().min(8) })

const appointmentConfirmationSchema = z.object({
  appointmentId: z.string().min(1).max(100),
  phone: z.string().min(8),
  patientName: z.string().trim().min(1).max(100),
  /** ISO 8601 com fuso, ex.: 2026-12-18T14:30:00-03:00 */
  dateTime: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
  professional: z.string().trim().max(100).optional(),
  clinicName: z.string().trim().max(100).optional(),
})

const runSchema = z.object({
  dryRun: z.boolean().default(false),
  /** Só estas profissionais; vazio/ausente = as ativas da configuração */
  professionalIds: z.array(z.string().regex(/^\d+$/)).max(50).optional(),
})

const billingRunSchema = z.object({
  dryRun: z.boolean().default(false),
  professionalId: z.string().regex(/^\d+$/),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Informe o nome do paciente').max(80),
        /** Celular com DDD (com ou sem 55) */
        phone: z
          .string()
          .trim()
          .refine((v) => /^(55)?[1-9]{2}9?\d{8}$/.test(v.replace(/\D/g, '')), 'Celular inválido: use DDD + número'),
        amount: z.number().positive('O valor deve ser maior que zero').max(1_000_000),
        dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Vencimento inválido'),
      }),
    )
    .min(1, 'Informe ao menos uma cobrança')
    .max(200),
})

const logsQuerySchema = z.object({
  minLevel: z.coerce.number().int().min(0).max(60).default(0),
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
})

const errorStatus: Record<WhatsAppError['code'], number> = {
  NOT_CONNECTED: 503,
  INVALID_PHONE: 400,
  NOT_ON_WHATSAPP: 422,
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

export function buildServer(deps: {
  whatsapp: WhatsAppService
  appointmentConfirmation: AppointmentConfirmationService
  scheduler: ConfirmationScheduler | null
  billing: BillingService | null
  settings: SettingsStore<typeof whatsappSettingsSchema>
  logs: LogBuffer
  apiKey: string
  logger: Logger
}) {
  const { whatsapp, appointmentConfirmation, scheduler, billing, settings, logs, apiKey } = deps
  const app = Fastify({ loggerInstance: deps.logger })

  app.get('/health', { logLevel: 'warn' }, async () => ({ ok: true }))

  // Todas as rotas abaixo exigem o header x-api-key
  app.register(async (api) => {
    api.addHook('onRequest', async (req, reply) => {
      const key = req.headers['x-api-key']
      if (typeof key !== 'string' || !safeEqual(key, apiKey)) {
        return reply.code(401).send({ error: 'Não autorizado' })
      }
    })

    api.setErrorHandler((err, _req, reply) => {
      if (err instanceof RunInProgressError || err instanceof BillingRunInProgressError) {
        return reply.code(409).send({ error: err.message })
      }
      if (err instanceof BillingInputError) return reply.code(400).send({ error: err.message })
      if (err instanceof WhatsAppError) {
        return reply.code(errorStatus[err.code]).send({ error: err.message, code: err.code })
      }
      if (err instanceof z.ZodError) {
        return reply.code(400).send({ error: 'Dados inválidos', details: z.flattenError(err).fieldErrors })
      }
      api.log.error(err)
      return reply.code(500).send({ error: 'Erro interno' })
    })

    // ---- Painel: configurações e logs
    api.get('/settings', { logLevel: 'warn' }, async () => ({
      settings: settings.get(),
      defaults: settings.getDefaults(),
    }))
    api.put('/settings', async (req) => ({ settings: settings.update(req.body) }))
    // ---- Envio automático de confirmações
    api.get('/confirmations/status', { logLevel: 'warn' }, async (_req, reply) =>
      scheduler ? await scheduler.status() : reply.code(503).send({ error: 'Serviço de agendamentos não configurado' }),
    )
    /** Envia agora (ou só mostra a prévia com dryRun) as confirmações do próximo dia útil */
    api.post('/confirmations/run', async (req, reply) => {
      if (!scheduler) return reply.code(503).send({ error: 'Serviço de agendamentos não configurado' })
      const { dryRun, professionalIds } = runSchema.parse(req.body ?? {})
      if (dryRun) return scheduler.run('manual', { dryRun, professionalIds })
      // envio real pode levar vários minutos (intervalo entre mensagens): roda em segundo plano
      scheduler.startRun('manual', { professionalIds })
      return reply.code(202).send({ started: true })
    })

    // ---- Cobrança (disparo manual)
    /** Andamento do envio, histórico de cobranças e último relatório */
    api.get('/billing/status', { logLevel: 'warn' }, async (_req, reply) =>
      billing ? billing.status() : reply.code(503).send({ error: 'Serviço de agendamentos não configurado' }),
    )
    /** Envia as cobranças informadas (ou só a prévia, com dryRun), com o Pix da profissional */
    api.post('/billing/run', async (req, reply) => {
      if (!billing) return reply.code(503).send({ error: 'Serviço de agendamentos não configurado' })
      const { dryRun, professionalId, items } = billingRunSchema.parse(req.body ?? {})
      if (dryRun) return billing.run({ professionalId, items, dryRun })
      if (whatsapp.getStatus().status !== 'connected') return reply.code(503).send({ error: 'WhatsApp não está conectado' })
      billing.startRun({ professionalId, items })
      return reply.code(202).send({ started: true })
    })

    /** Logs recentes em memória (mais recentes primeiro) */
    api.get('/logs', { logLevel: 'warn' }, async (req) => logs.query(logsQuerySchema.parse(req.query)))

    /** Status da conexão e, se estiver aguardando, o QR code em data URL. */
    api.get('/whatsapp/status', { logLevel: 'warn' }, async () => ({
      ...whatsapp.getStatus(),
      qr: await whatsapp.getQrDataUrl(),
    }))

    /** Verifica se um telefone tem WhatsApp. */
    api.post('/whatsapp/check', async (req) => {
      const { phone } = checkSchema.parse(req.body)
      try {
        return { exists: true, jid: await whatsapp.resolveJid(phone) }
      } catch (err) {
        if (err instanceof WhatsAppError && err.code === 'NOT_ON_WHATSAPP') return { exists: false }
        throw err
      }
    })

    /** Envia uma mensagem de texto. */
    api.post('/whatsapp/messages', async (req, reply) => {
      const { phone, text } = sendSchema.parse(req.body)
      const sent = await whatsapp.sendText(phone, text)
      return reply.code(201).send(sent)
    })

    /** Envia o pedido de confirmação de consulta com os botões Confirmar / Reagendar / Cancelar. */
    api.post('/whatsapp/templates/appointment-confirmation', async (req, reply) => {
      const params = appointmentConfirmationSchema.parse(req.body)
      const sent = await appointmentConfirmation.send(params)
      return reply.code(201).send(sent)
    })

    /** Desconecta o número e gera um novo QR code. */
    /** Desconecta e já devolve o novo status, com o QR code (se ficou pronto a tempo) */
    api.post('/whatsapp/logout', async () => {
      await whatsapp.logout()
      return { ...whatsapp.getStatus(), qr: await whatsapp.getQrDataUrl() }
    })
  })

  return app
}
