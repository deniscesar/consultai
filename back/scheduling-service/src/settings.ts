import { z } from 'zod'
import { parseWorkHours } from './availability/time.js'
import { pixSchema } from './pix.js'

const reschedulingSchema = z.object({
  /** Intervalo entre os horários oferecidos (minutos) */
  slotStepMinutes: z.number().int().min(5).max(240),
  /** Quantos dias à frente procurar horários */
  searchDays: z.number().int().min(1).max(120),
})
export type ReschedulingRules = z.infer<typeof reschedulingSchema>

/** Configurações do scheduling-service editáveis pelo painel */
const baseSchema = z.object({
  /** Faixas de atendimento de segunda a sexta, ex.: "08:00-12:00,13:00-18:00" */
  workHours: z
    .string()
    .trim()
    .refine(
      (v) => {
        try {
          parseWorkHours(v)
          return true
        } catch {
          return false
        }
      },
      { message: 'Use faixas HH:MM-HH:MM separadas por vírgula, ex.: 08:00-12:00,13:00-18:00' },
    ),
  /**
   * Opções de remarcação padrão: valem para profissionais sem opções próprias
   * (ex.: consulta de uma profissional que não está cadastrada no painel).
   */
  slotStepMinutes: reschedulingSchema.shape.slotStepMinutes,
  searchDays: reschedulingSchema.shape.searchDays,
  /**
   * Profissionais cuja agenda é lida no Simples Dental (filtro idsProfissional).
   * Só as ativas entram na busca. Lista vazia = profissional do usuário logado.
   */
  professionals: z
    .array(
      z.object({
        id: z.number().int().positive(),
        name: z.string().trim().min(1).max(80),
        active: z.boolean(),
        /** Envio automático das confirmações desta profissional (seg–sex, para o próximo dia útil) */
        autoConfirmation: z
          .object({
            enabled: z.boolean(),
            /** HH:MM no fuso da clínica */
            time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'),
          })
          .default({ enabled: false, time: '08:00' }),
        /** Opções de remarcação desta profissional (ausente = copia o padrão ao carregar) */
        rescheduling: reschedulingSchema.optional(),
        /** Chave Pix de recebimento da profissional (null = não cadastrada) */
        pix: pixSchema.nullable().default(null),
      }),
    )
    .max(50)
    .refine((l) => new Set(l.map((p) => p.id)).size === l.length, { message: 'Há profissionais com o mesmo ID' }),
  /** Feriados locais/recessos: YYYY-MM-DD (data única) ou MM-DD (todo ano) */
  extraHolidays: z
    .array(z.string().regex(/^(\d{4}-)?\d{2}-\d{2}$/, 'Use YYYY-MM-DD ou MM-DD'))
    .max(200),
})

/** Toda profissional sai com as suas opções de remarcação (as antigas herdam o padrão) */
export const schedulingSettingsSchema = baseSchema.transform((s) => ({
  ...s,
  professionals: s.professionals.map((p) => ({
    ...p,
    rescheduling: p.rescheduling ?? { slotStepMinutes: s.slotStepMinutes, searchDays: s.searchDays },
  })),
}))

/** Opções de remarcação da profissional (ou o padrão, se não estiver cadastrada) */
export function reschedulingRulesFor(s: SchedulingSettings, professionalId: string | number): ReschedulingRules {
  const p = s.professionals.find((x) => String(x.id) === String(professionalId))
  return p?.rescheduling ?? { slotStepMinutes: s.slotStepMinutes, searchDays: s.searchDays }
}

/** Ids das profissionais ativas; null = usar a do usuário logado (lista vazia) */
export function activeProfessionalIds(s: SchedulingSettings): number[] | null {
  if (s.professionals.length === 0) return null
  return s.professionals.filter((p) => p.active).map((p) => p.id)
}

export type SchedulingSettings = z.infer<typeof schedulingSettingsSchema>
