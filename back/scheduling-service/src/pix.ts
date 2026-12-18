import { z } from 'zod'

/**
 * Chave Pix de recebimento (por profissional).
 *
 * A chave é guardada normalizada, no formato do DICT/Banco Central:
 *  - cpf / cnpj: só dígitos (11 / 14), com dígitos verificadores conferidos
 *  - email: minúsculo
 *  - phone: +55DDDNÚMERO (ex.: +5511987654321)
 *  - random (aleatória/EVP): UUID minúsculo
 *
 * Nome do recebedor (até 25) e cidade (até 15) são os limites do BR Code
 * (QR code / Pix copia e cola).
 */
export const PIX_KEY_TYPES = ['cpf', 'cnpj', 'email', 'phone', 'random'] as const
export type PixKeyType = (typeof PIX_KEY_TYPES)[number]

const onlyDigits = (v: string) => v.replace(/\D/g, '')

export function isValidCpf(v: string): boolean {
  const d = onlyDigits(v)
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false
  const calc = (len: number) => {
    let sum = 0
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i)
    const r = (sum * 10) % 11
    return r === 10 ? 0 : r
  }
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10])
}

export function isValidCnpj(v: string): boolean {
  const d = onlyDigits(v)
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false
  const calc = (len: number) => {
    const weights = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
    const sum = weights.reduce((acc, w, i) => acc + Number(d[i]) * w, 0)
    const r = sum % 11
    return r < 2 ? 0 : 11 - r
  }
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13])
}

/** Normaliza a chave; null = inválida para o tipo */
export function normalizePixKey(type: PixKeyType, raw: string): string | null {
  const v = raw.trim()
  switch (type) {
    case 'cpf':
      return isValidCpf(v) ? onlyDigits(v) : null
    case 'cnpj':
      return isValidCnpj(v) ? onlyDigits(v) : null
    case 'email': {
      const e = v.toLowerCase()
      return e.length <= 77 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null
    }
    case 'phone': {
      let d = onlyDigits(v)
      if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2)
      // DDD (2) + fixo (8) ou celular (9, começando com 9)
      if (!/^[1-9]{2}(9\d{8}|[2-8]\d{7})$/.test(d)) return null
      return `+55${d}`
    }
    case 'random': {
      const u = v.toLowerCase()
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(u) ? u : null
    }
  }
}

const KEY_LABEL: Record<PixKeyType, string> = {
  cpf: 'CPF',
  cnpj: 'CNPJ',
  email: 'e-mail',
  phone: 'celular',
  random: 'chave aleatória',
}

export const pixSchema = z
  .object({
    keyType: z.enum(PIX_KEY_TYPES),
    key: z.string().trim().min(1, 'Informe a chave Pix').max(100),
    /** Nome de quem recebe (aparece para o pagador) */
    receiverName: z.string().trim().min(1, 'Informe o nome do recebedor').max(25, 'Nome do recebedor: até 25 caracteres'),
    city: z.string().trim().min(1, 'Informe a cidade').max(15, 'Cidade: até 15 caracteres'),
  })
  .transform((p, ctx) => {
    const key = normalizePixKey(p.keyType, p.key)
    if (!key) {
      ctx.addIssue({ code: 'custom', message: `Chave Pix inválida para o tipo ${KEY_LABEL[p.keyType]}` })
      return z.NEVER
    }
    return { ...p, key }
  })

export type PixSettings = z.infer<typeof pixSchema>
