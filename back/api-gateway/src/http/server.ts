import cookie from '@fastify/cookie'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import type { Logger } from 'pino'
import { z } from 'zod'
import type { LoginThrottle } from '../auth/login-throttle.js'
import { verifyPassword } from '../auth/password.js'
import type { Session, SessionSigner } from '../auth/session.js'
import type { LogBuffer, LogEntry } from '../infra/logging.js'
import { ServiceUnavailableError, UpstreamError, type ServiceClient } from '../services.js'

const SESSION_COOKIE = 'consultai_session'
/** Header exigido em toda chamada que altera algo (proteção contra CSRF) */
const CSRF_HEADER = 'x-consultai'

declare module 'fastify' {
  interface FastifyRequest {
    session?: Session
  }
}

const loginSchema = z.object({
  username: z.string().trim().min(1).max(100),
  password: z.string().min(1).max(200),
})

const logsQuerySchema = z.object({
  service: z.enum(['all', 'gateway', 'whatsapp', 'scheduling']).default('all'),
  minLevel: z.coerce.number().int().min(0).max(60).default(0),
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(300),
})

interface Deps {
  logger: Logger
  logs: LogBuffer
  signer: SessionSigner
  throttle: LoginThrottle
  admin: { username: string; passwordHash: string }
  cookieSecure: boolean
  sessionMaxAgeSec: number
  whatsapp: ServiceClient
  scheduling: ServiceClient
}

export function buildServer(deps: Deps) {
  const { signer, throttle, admin, whatsapp, scheduling, logs } = deps
  const app = Fastify({ loggerInstance: deps.logger, trustProxy: true })
  app.register(cookie)

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('x-frame-options', 'DENY')
    reply.header('referrer-policy', 'same-origin')
    reply.header('cache-control', 'no-store')
  })

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof z.ZodError) {
      return reply.code(400).send({ error: 'Dados inválidos', details: z.flattenError(err).fieldErrors })
    }
    if (err instanceof ServiceUnavailableError) {
      return reply.code(503).send({ error: `O serviço "${err.service}" não está respondendo` })
    }
    if (err instanceof UpstreamError) {
      // repassa a resposta do serviço (já sem chaves)
      return reply.code(err.status).send(err.body ?? { error: err.message })
    }
    req.log.error(err)
    return reply.code(500).send({ error: 'Erro interno' })
  })

  const setSessionCookie = (reply: FastifyReply, value: string, maxAge: number) =>
    reply.setCookie(SESSION_COOKIE, value, {
      httpOnly: true,
      sameSite: 'strict',
      secure: deps.cookieSecure,
      path: '/',
      maxAge,
    })

  app.get('/api/health', { logLevel: 'warn' }, async () => ({ ok: true }))

  // ---------------------------------------------------------------- login

  app.post('/api/auth/login', async (req, reply) => {
    const key = req.ip
    const wait = throttle.retryAfter(key)
    if (wait > 0) {
      return reply
        .code(429)
        .header('retry-after', String(wait))
        .send({ error: `Muitas tentativas. Tente de novo em ${Math.ceil(wait / 60)} min.` })
    }

    const { username, password } = loginSchema.parse(req.body)
    // sempre verifica a senha (mesmo com usuário errado) para não revelar usuários pelo tempo
    const passwordOk = await verifyPassword(password, admin.passwordHash)
    if (!passwordOk || username !== admin.username) {
      throttle.fail(key)
      req.log.warn({ username }, 'Login recusado')
      return reply.code(401).send({ error: 'Usuário ou senha inválidos' })
    }

    throttle.succeed(key)
    const { token, session } = signer.create(username)
    setSessionCookie(reply, token, deps.sessionMaxAgeSec)
    req.log.info({ username }, 'Login no painel')
    return { username: session.username, expiresAt: session.exp }
  })

  app.post('/api/auth/logout', async (_req, reply) => {
    setSessionCookie(reply, '', 0)
    return { ok: true }
  })

  // ---------------------------------------------------------------- área logada

  app.register(async (api) => {
    api.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      const session = signer.verify(req.cookies[SESSION_COOKIE])
      if (!session) return reply.code(401).send({ error: 'Sessão expirada. Entre novamente.' })
      if (req.method !== 'GET' && req.headers[CSRF_HEADER] !== '1') {
        return reply.code(403).send({ error: 'Requisição recusada' })
      }
      req.session = session
    })

    api.get('/api/auth/me', { logLevel: 'warn' }, async (req) => ({
      username: req.session!.username,
      expiresAt: req.session!.exp,
    }))

    /** Situação dos serviços (para os indicadores do painel) */
    api.get('/api/services', { logLevel: 'warn' }, async () => {
      const [w, s] = await Promise.all([whatsapp.isUp(), scheduling.isUp()])
      return { whatsapp: w, scheduling: s }
    })

    // --- WhatsApp
    api.get('/api/whatsapp/status', { logLevel: 'warn' }, async () => whatsapp.call('GET', '/whatsapp/status'))
    api.post('/api/whatsapp/logout', async (req) => {
      req.log.info({ username: req.session!.username }, 'Desconexão do WhatsApp pedida pelo painel')
      return whatsapp.call('POST', '/whatsapp/logout')
    })

    // --- Confirmações automáticas
    api.get('/api/confirmations', { logLevel: 'warn' }, async () => whatsapp.call('GET', '/confirmations/status'))
    api.post('/api/confirmations/run', async (req) => {
      const body = z
        .object({
          dryRun: z.boolean().default(false),
          professionalIds: z.array(z.string().regex(/^\d+$/)).max(50).optional(),
        })
        .parse(req.body ?? {})
      req.log.info(
        { username: req.session!.username, dryRun: body.dryRun, professionalIds: body.professionalIds },
        body.dryRun ? 'Prévia de confirmações' : 'Envio manual de confirmações',
      )
      return whatsapp.call('POST', '/confirmations/run', body)
    })

    // --- Agenda da profissional (consultas e bloqueios)
    api.get('/api/calendar', { logLevel: 'warn' }, async (req) => {
      const q = z
        .object({ from: z.string().max(40), to: z.string().max(40), professionalId: z.string().regex(/^\d+$/) })
        .parse(req.query)
      return scheduling.call('GET', `/calendar?${new URLSearchParams(q)}`)
    })

    // --- Cobrança (disparo manual, dados informados no painel)
    api.get('/api/billing/status', { logLevel: 'warn' }, async () => whatsapp.call('GET', '/billing/status'))
    api.post('/api/billing/run', async (req) => {
      // validação completa no whatsapp-service
      const body = z
        .object({
          dryRun: z.boolean().default(false),
          professionalId: z.string().regex(/^\d+$/),
          items: z.array(z.record(z.string(), z.unknown())).min(1).max(200),
        })
        .parse(req.body ?? {})
      req.log.info(
        {
          username: req.session!.username,
          dryRun: body.dryRun,
          professionalId: body.professionalId,
          charges: body.items.length,
        },
        body.dryRun ? 'Prévia de cobranças' : 'Envio de cobranças solicitado pelo painel',
      )
      return whatsapp.call('POST', '/billing/run', body)
    })

    // --- Simples Dental (teste de conexão)
    api.get('/api/scheduling/session', async () => scheduling.call('GET', '/simples-dental/session'))

    // --- Configurações
    for (const svc of [whatsapp, scheduling]) {
      api.get(`/api/settings/${svc.name}`, { logLevel: 'warn' }, async () => svc.call('GET', '/settings'))
      api.put(`/api/settings/${svc.name}`, async (req) => {
        req.log.info({ username: req.session!.username, target: svc.name }, 'Alteração de configurações pedida')
        return svc.call('PUT', '/settings', req.body)
      })
    }

    // --- Logs de todos os serviços, mais recentes primeiro
    api.get('/api/logs', { logLevel: 'warn' }, async (req) => {
      const q = logsQuerySchema.parse(req.query)
      const qs = new URLSearchParams({ minLevel: String(q.minLevel), after: String(q.after), limit: String(q.limit) })
      const sources: Promise<{ service: string; entries: LogEntry[]; error?: string }>[] = []

      if (q.service === 'all' || q.service === 'gateway') {
        sources.push(Promise.resolve({ service: 'gateway', entries: logs.query(q) }))
      }
      for (const svc of [whatsapp, scheduling]) {
        if (q.service !== 'all' && q.service !== svc.name) continue
        sources.push(
          svc
            .call<LogEntry[]>('GET', `/logs?${qs}`)
            .then((entries) => ({ service: svc.name, entries }))
            .catch(() => ({ service: svc.name, entries: [], error: 'indisponível' })),
        )
      }

      const results = await Promise.all(sources)
      const entries = results
        .flatMap((r) => r.entries.map((e) => ({ ...e, service: (e.service as string | undefined) ?? r.service })))
        .sort((a, b) => b.time - a.time)
        .slice(0, q.limit)
      const unavailable = results.filter((r) => r.error).map((r) => r.service)
      return { entries, unavailable }
    })
  })

  return app
}
