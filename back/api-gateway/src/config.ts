import { z } from 'zod'

const schema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // --- Login do painel
  ADMIN_USERNAME: z.string().trim().min(1, 'defina o usuário do painel'),
  /** Gerado com: npm run hash-password */
  ADMIN_PASSWORD_HASH: z.string().startsWith('scrypt$', 'gere com: npm run hash-password'),
  /** Segredo para assinar a sessão (mín. 32 caracteres) */
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET precisa ter pelo menos 32 caracteres'),
  SESSION_HOURS: z.coerce.number().min(1).max(24 * 30).default(12),
  /** true em produção (HTTPS): o cookie só trafega por conexão segura */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // --- Serviços internos
  WHATSAPP_SERVICE_URL: z.url().default('http://127.0.0.1:3333'),
  WHATSAPP_API_KEY: z.string().min(16),
  SCHEDULING_SERVICE_URL: z.url().default('http://127.0.0.1:3334'),
  SCHEDULING_API_KEY: z.string().min(16),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  console.error('Configuração inválida:', z.flattenError(parsed.error).fieldErrors)
  process.exit(1)
}

export const config = parsed.data
