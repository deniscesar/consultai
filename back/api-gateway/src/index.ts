import { LoginThrottle } from './auth/login-throttle.js'
import { SessionSigner } from './auth/session.js'
import { config } from './config.js'
import { buildServer } from './http/server.js'
import { createLogger } from './infra/logging.js'
import { ServiceClient } from './services.js'

const { logger, logs } = createLogger(config.LOG_LEVEL, 'gateway')
const sessionMs = config.SESSION_HOURS * 3600_000

const app = buildServer({
  logger,
  logs,
  signer: new SessionSigner(config.SESSION_SECRET, sessionMs),
  throttle: new LoginThrottle(),
  admin: { username: config.ADMIN_USERNAME, passwordHash: config.ADMIN_PASSWORD_HASH },
  cookieSecure: config.COOKIE_SECURE,
  sessionMaxAgeSec: Math.floor(sessionMs / 1000),
  whatsapp: new ServiceClient('whatsapp', config.WHATSAPP_SERVICE_URL, config.WHATSAPP_API_KEY),
  scheduling: new ServiceClient('scheduling', config.SCHEDULING_SERVICE_URL, config.SCHEDULING_API_KEY),
})

await app.listen({ port: config.PORT, host: config.HOST })

async function shutdown(signal: string) {
  logger.info({ signal }, 'Encerrando…')
  await app.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
