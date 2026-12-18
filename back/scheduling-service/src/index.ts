import { AvailabilityService } from './availability/availability.service.js'
import { HolidayCalendar } from './availability/holidays.js'
import { parseWorkHours } from './availability/time.js'
import { config } from './config.js'
import { DelinquentsService } from './billing/delinquents.service.js'
import { ConfirmationBatchService } from './confirmations/confirmation-batch.service.js'
import { createLogger } from './infra/logging.js'
import { SettingsStore } from './infra/settings-store.js'
import {
  activeProfessionalIds,
  reschedulingRulesFor,
  schedulingSettingsSchema,
  type SchedulingSettings,
} from './settings.js'
import { buildServer } from './http/server.js'
import { SimplesDentalClient } from './providers/simples-dental/client.js'
import { SimplesDentalProvider } from './providers/simples-dental/simples-dental.provider.js'

const { logger, logs } = createLogger(config.LOG_LEVEL, 'scheduling')

const settings = new SettingsStore(config.SETTINGS_FILE, schedulingSettingsSchema, {
  workHours: config.WORK_HOURS,
  slotStepMinutes: config.SLOT_STEP_MINUTES,
  searchDays: config.RESCHEDULE_SEARCH_DAYS,
  extraHolidays: config.EXTRA_HOLIDAYS,
  // padrão vindo do .env (sem nome); depois, editado pelo painel
  professionals: config.SIMPLES_DENTAL_PROFESSIONAL_IDS.map((id) => ({
    id,
    name: `Profissional ${id}`,
    active: true,
    autoConfirmation: { enabled: false, time: '08:00' },
    rescheduling: { slotStepMinutes: config.SLOT_STEP_MINUTES, searchDays: config.RESCHEDULE_SEARCH_DAYS },
    pix: null,
  })),
})
const rulesFrom = (s: SchedulingSettings) => ({
  workHours: parseWorkHours(s.workHours),
  holidays: new HolidayCalendar(s.extraHolidays),
})

const simplesDental = new SimplesDentalClient({
  baseUrl: config.SIMPLES_DENTAL_BASE_URL,
  username: config.SIMPLES_DENTAL_USERNAME,
  password: config.SIMPLES_DENTAL_PASSWORD,
  companyId: config.SIMPLES_DENTAL_COMPANY_ID,
  timeZone: config.TIMEZONE,
  logger,
})
const provider = new SimplesDentalProvider(simplesDental, () => activeProfessionalIds(settings.get()))

const availability = new AvailabilityService(provider, {
  timeZone: config.TIMEZONE,
  ...rulesFrom(settings.get()),
  // intervalo e dias de busca: de cada profissional (lidos a cada pedido)
  reschedulingFor: (professionalId) => reschedulingRulesFor(settings.get(), professionalId),
  logger,
})
settings.onChange((s) => {
  availability.updateRules(rulesFrom(s))
  logger.info('Configurações atualizadas pelo painel')
})

const confirmationBatch = new ConfirmationBatchService(provider, availability, config.TIMEZONE, logger)

const delinquents = new DelinquentsService(simplesDental, logger)

const app = buildServer({ provider, availability, confirmationBatch, delinquents, simplesDental, settings, logs, apiKey: config.API_KEY, logger })
await app.listen({ port: config.PORT, host: config.HOST })

async function shutdown(signal: string) {
  logger.info({ signal }, 'Encerrando…')
  await app.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
