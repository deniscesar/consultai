import { z } from 'zod'

const schema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(3333),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  WA_SESSION_DB: z.string().default('./data/whatsapp-session.db'),
  /** Configurações editadas pelo painel */
  SETTINGS_FILE: z.string().default('./data/settings.json'),
  /** Registro dos envios automáticos (evita mandar duas vezes) */
  CONFIRMATIONS_STATE_FILE: z.string().default('./data/confirmations.json'),
  /** Registro das cobranças enviadas */
  BILLING_STATE_FILE: z.string().default('./data/billing.json'),
  WA_SEND_INTERVAL_MS: z.coerce.number().int().min(0).default(3000),
  TIMEZONE: z.string().default('America/Sao_Paulo'),
  /** scheduling-service (Simples Dental). Sem ele, as respostas só são registradas. */
  SCHEDULING_SERVICE_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
  SCHEDULING_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  /** Só para testes: processa cliques/respostas na conversa consigo mesmo */
  WA_ALLOW_SELF_CHAT: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  API_KEY: z.string().min(16, 'API_KEY precisa ter pelo menos 16 caracteres'),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  console.error('Configuração inválida:', z.flattenError(parsed.error).fieldErrors)
  process.exit(1)
}

if (parsed.data.SCHEDULING_SERVICE_URL && !parsed.data.SCHEDULING_API_KEY) {
  console.error('Configuração inválida: SCHEDULING_API_KEY é obrigatória quando SCHEDULING_SERVICE_URL está definida')
  process.exit(1)
}

export const config = parsed.data
