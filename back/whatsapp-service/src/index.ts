import { config } from './config.js'
import { buildServer } from './http/server.js'
import { AppointmentConfirmationService } from './appointments/appointment-flow.service.js'
import { BillingService } from './billing/billing.service.js'
import { ConfirmationScheduler } from './confirmations/confirmation-scheduler.js'
import { createLogger } from './infra/logging.js'
import { SettingsStore } from './infra/settings-store.js'
import { SchedulingClient } from './scheduling/scheduling.client.js'
import { defaultWhatsAppSettings, whatsappSettingsSchema } from './settings.js'
import { WhatsAppService } from './whatsapp/whatsapp.service.js'

const { logger, logs } = createLogger(config.LOG_LEVEL, 'whatsapp')

const settings = new SettingsStore(
  config.SETTINGS_FILE,
  whatsappSettingsSchema,
  defaultWhatsAppSettings(config.WA_SEND_INTERVAL_MS),
)

const whatsapp = new WhatsAppService({
  sessionDbPath: config.WA_SESSION_DB,
  sendIntervalMs: settings.get().sendIntervalSeconds * 1000,
  allowSelfChat: config.WA_ALLOW_SELF_CHAT,
  logger,
})

whatsapp.on('status', (status) => logger.info({ status }, 'Status do WhatsApp'))
settings.onChange((s) => {
  whatsapp.setSendInterval(s.sendIntervalSeconds * 1000)
  logger.info('Configurações atualizadas pelo painel')
})

if (config.WA_ALLOW_SELF_CHAT) logger.warn('Modo de teste: respostas na conversa consigo mesmo serão processadas')

const scheduling = config.SCHEDULING_SERVICE_URL
  ? new SchedulingClient(config.SCHEDULING_SERVICE_URL, config.SCHEDULING_API_KEY!)
  : null
if (!scheduling) logger.warn('SCHEDULING_SERVICE_URL não definida: respostas não atualizam a agenda')

const appointmentConfirmation = new AppointmentConfirmationService(
  whatsapp,
  scheduling,
  logger,
  config.TIMEZONE,
  () => settings.get(),
)

const scheduler = scheduling
  ? new ConfirmationScheduler({
      whatsapp,
      flow: appointmentConfirmation,
      scheduling,
      statePath: config.CONFIRMATIONS_STATE_FILE,
      timeZone: config.TIMEZONE,
      logger,
    })
  : null

const billing = scheduling
  ? new BillingService({
      whatsapp,
      scheduling,
      settings: () => settings.get(),
      statePath: config.BILLING_STATE_FILE,
      timeZone: config.TIMEZONE,
      logger,
    })
  : null

const app = buildServer({ whatsapp, appointmentConfirmation, scheduler, billing, settings, logs, apiKey: config.API_KEY, logger })

await whatsapp.start()
await app.listen({ port: config.PORT, host: config.HOST })
scheduler?.start()

async function shutdown(signal: string) {
  logger.info({ signal }, 'Encerrando…')
  scheduler?.stop()
  await app.close()
  await whatsapp.stop()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
