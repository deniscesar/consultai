import { z } from 'zod'
import { parseWorkHours } from './availability/time.js'

const schema = z.object({
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(3334),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Configurações editadas pelo painel (têm prioridade sobre as variáveis acima) */
  SETTINGS_FILE: z.string().default('./data/settings.json'),
  API_KEY: z.string().min(16, 'API_KEY precisa ter pelo menos 16 caracteres'),
  TIMEZONE: z.string().default('America/Sao_Paulo'),

  SIMPLES_DENTAL_BASE_URL: z.url().default('https://api.simplesdental.com'),
  SIMPLES_DENTAL_USERNAME: z.string().min(1, 'informe o usuário do Simples Dental'),
  SIMPLES_DENTAL_PASSWORD: z.string().min(1, 'informe a senha do Simples Dental'),
  SIMPLES_DENTAL_COMPANY_ID: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().positive().optional()),
  /** Ids dos profissionais cuja agenda é lida, separados por vírgula. Vazio = o do usuário logado. */
  SIMPLES_DENTAL_PROFESSIONAL_IDS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean).map(Number))
    .pipe(z.array(z.number().int().positive())),

  // --- Remarcação
  /** Faixas de atendimento (segunda a sexta), ex.: 08:00-12:00,13:00-18:00 */
  WORK_HOURS: z
    .string()
    .default('08:00-12:00,13:00-18:00')
    .refine(
      (v) => {
        try {
          parseWorkHours(v)
          return true
        } catch {
          return false
        }
      },
      { message: 'Use faixas HH:MM-HH:MM separadas por vírgula' },
    ),
  /** Intervalo entre os horários oferecidos, em minutos */
  SLOT_STEP_MINUTES: z.coerce.number().int().min(5).max(240).default(30),
  /** Quantos dias à frente procurar horários */
  RESCHEDULE_SEARCH_DAYS: z.coerce.number().int().min(1).max(120).default(30),
  /** Feriados locais/recessos além dos nacionais: YYYY-MM-DD (único) ou MM-DD (todo ano), separados por vírgula */
  EXTRA_HOLIDAYS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
})

const parsed = schema.safeParse(process.env)
if (!parsed.success) {
  console.error('Configuração inválida:', z.flattenError(parsed.error).fieldErrors)
  process.exit(1)
}

export const config = parsed.data
