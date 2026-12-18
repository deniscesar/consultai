import { timingSafeEqual } from 'node:crypto'
import Fastify from 'fastify'
import type { Logger } from 'pino'
import { z } from 'zod'
import {
  AppointmentCancelledError,
  AppointmentNotFoundError,
  SlotUnavailableError,
  type AvailabilityService,
} from '../availability/availability.service.js'
import type { DelinquentsService } from '../billing/delinquents.service.js'
import type { ConfirmationBatchService } from '../confirmations/confirmation-batch.service.js'
import type { LogBuffer } from '../infra/logging.js'
import type { SettingsStore } from '../infra/settings-store.js'
import { SimplesDentalError, type SimplesDentalClient } from '../providers/simples-dental/client.js'
import type { schedulingSettingsSchema } from '../settings.js'
import { NotImplementedError, type SchedulingProvider } from '../providers/types.js'

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a)
  const bb = Buffer.from(b)
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

const rangeSchema = z.object({
  from: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
  to: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
})
const idSchema = z.object({ id: z.string().min(1) })
const calendarSchema = z
  .object({
    from: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
    to: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
    professionalId: z.string().regex(/^\d+$/, 'professionalId numérico'),
  })
  .refine((q) => q.to > q.from && q.to.getTime() - q.from.getTime() <= 62 * 86_400_000, {
    message: 'Período inválido (máximo de 62 dias)',
  })
const cancelSchema = z.object({ reason: z.string().max(500).optional() }).optional()
const slotsQuerySchema = z.object({
  after: z.iso
    .datetime({ offset: true })
    .transform((v) => new Date(v))
    .optional(),
  limit: z.coerce.number().int().min(1).max(10).default(3),
})
const batchQuerySchema = z.object({
  /** Dia do envio (padrão: hoje no fuso da clínica) */
  runDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** Ids separados por vírgula; vazio = as profissionais ativas da configuração */
  professionalIds: z
    .string()
    .regex(/^\d+(,\d+)*$/, 'Use ids numéricos separados por vírgula')
    .transform((v) => v.split(','))
    .optional(),
})
const logsQuerySchema = z.object({
  minLevel: z.coerce.number().int().min(0).max(60).default(0),
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
})
const rescheduleSchema = z.object({
  start: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
})

export function buildServer(deps: {
  provider: SchedulingProvider
  availability: AvailabilityService
  confirmationBatch: ConfirmationBatchService
  delinquents: DelinquentsService
  simplesDental: SimplesDentalClient
  settings: SettingsStore<typeof schedulingSettingsSchema>
  logs: LogBuffer
  apiKey: string
  logger: Logger
}) {
  const { provider, availability, confirmationBatch, delinquents, simplesDental, settings, logs, apiKey } = deps
  const app = Fastify({ loggerInstance: deps.logger })

  app.get('/health', { logLevel: 'warn' }, async () => ({ ok: true }))

  app.register(async (api) => {
    api.addHook('onRequest', async (req, reply) => {
      const key = req.headers['x-api-key']
      if (typeof key !== 'string' || !safeEqual(key, apiKey)) {
        return reply.code(401).send({ error: 'Não autorizado' })
      }
    })

    api.setErrorHandler((err, _req, reply) => {
      if (err instanceof z.ZodError) {
        return reply.code(400).send({ error: 'Dados inválidos', details: z.flattenError(err).fieldErrors })
      }
      if (err instanceof NotImplementedError) return reply.code(501).send({ error: err.message })
      if (err instanceof AppointmentNotFoundError) return reply.code(404).send({ error: err.message })
      if (err instanceof SlotUnavailableError) return reply.code(409).send({ error: err.message })
      if (err instanceof AppointmentCancelledError) {
        return reply.code(422).send({ error: err.message, code: 'APPOINTMENT_CANCELLED' })
      }
      if (err instanceof SimplesDentalError && err.status === 404) {
        return reply.code(404).send({ error: 'Consulta não encontrada' })
      }
      if (err instanceof SimplesDentalError) {
        api.log.warn({ err }, 'Erro no Simples Dental')
        return reply.code(502).send({ error: err.message })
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
    /** Logs recentes em memória (mais recentes primeiro) */
    api.get('/logs', { logLevel: 'warn' }, async (req) => logs.query(logsQuerySchema.parse(req.query)))

    // ---- Confirmações automáticas
    /** Consultas do próximo dia útil que devem receber confirmação */
    api.get('/confirmations/batch', async (req) => confirmationBatch.build(batchQuerySchema.parse(req.query)))

    // ---- Cobrança
    /** Pacientes com recebimentos vencidos (indicador de inadimplência do Simples Dental), com celular completo */
    api.get('/billing/delinquents', async () => ({ items: await delinquents.list(), fetchedAt: new Date() }))

    // ---- Simples Dental: diagnóstico da conexão
    /** Faz login e lista as clínicas disponíveis (sem tokens) */
    api.get('/simples-dental/companies', async () => simplesDental.listCompanies())

    /** Clínica e profissional da sessão atual */
    api.get('/simples-dental/session', async () => {
      const { company, professional } = await simplesDental.getSession()
      return { company, professional }
    })

    // ---- Consultas (independente do sistema de agendamento)
    api.get('/appointments', async (req) => {
      const { from, to } = rangeSchema.parse(req.query)
      return provider.listAppointments(from, to)
    })

    /** Agenda de uma profissional: consultas (inclusive canceladas) e bloqueios da agenda */
    api.get('/calendar', async (req) => {
      const { from, to, professionalId } = calendarSchema.parse(req.query)
      const [appointments, busy] = await Promise.all([
        provider.listAppointments(from, to, { professionalIds: [professionalId] }),
        provider.listBusy(professionalId, from, to),
      ])
      return {
        appointments: appointments.map((a) => ({
          id: a.id,
          patientName: a.patient.name,
          start: a.start,
          end: a.end,
          status: a.status,
          sourceStatus: a.sourceStatus,
          room: a.room,
        })),
        blocks: busy
          .filter((b) => b.kind === 'commitment')
          .map((b) => ({ id: b.sourceId, start: b.start, end: b.end, allDay: b.allDay ?? false, description: b.description ?? null })),
      }
    })

    api.get('/appointments/:id', async (req, reply) => {
      const { id } = idSchema.parse(req.params)
      const appointment = await provider.getAppointment(id)
      return appointment ?? reply.code(404).send({ error: 'Consulta não encontrada' })
    })

    api.post('/appointments/:id/confirm', async (req) => {
      await provider.confirm(idSchema.parse(req.params).id)
      return { ok: true }
    })

    api.post('/appointments/:id/cancel', async (req) => {
      const { id } = idSchema.parse(req.params)
      await provider.cancel(id, cancelSchema.parse(req.body)?.reason)
      return { ok: true }
    })

    /**
     * Horários livres para remarcar (um por dia útil, o mais próximo do horário original).
     * `after`: só dias depois deste instante — use o início da última opção para "ver mais".
     */
    api.get('/appointments/:id/available-slots', async (req) => {
      const { id } = idSchema.parse(req.params)
      const { after, limit } = slotsQuerySchema.parse(req.query)
      const { appointment, durationMinutes, slots } = await availability.findSlots(id, { after, limit })
      return {
        appointment: { id: appointment.id, start: appointment.start, durationMinutes },
        slots,
      }
    })

    /** Remarca para `start` (confere se o horário ainda está livre; 409 se não estiver) */
    api.post('/appointments/:id/reschedule', async (req) => {
      const { id } = idSchema.parse(req.params)
      const { start } = rescheduleSchema.parse(req.body)
      const slot = await availability.reschedule(id, start)
      return { ok: true, ...slot }
    })
  })

  return app
}
