/** Validação da chave Pix — mesma regra do scheduling-service (src/pix.ts) */

export type PixKeyType = 'cpf' | 'cnpj' | 'email' | 'phone' | 'random'

export const PIX_KEY_TYPES: { value: PixKeyType; label: string; placeholder: string }[] = [
  { value: 'cpf', label: 'CPF', placeholder: '000.000.000-00' },
  { value: 'cnpj', label: 'CNPJ', placeholder: '00.000.000/0000-00' },
  { value: 'email', label: 'E-mail', placeholder: 'nome@exemplo.com.br' },
  { value: 'phone', label: 'Celular', placeholder: '(11) 91234-5678' },
  { value: 'random', label: 'Chave aleatória', placeholder: '123e4567-e89b-12d3-a456-426614174000' },
]

const onlyDigits = (v: string) => v.replace(/\D/g, '')

function isValidCpf(v: string): boolean {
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

function isValidCnpj(v: string): boolean {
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

/** Chave normalizada (como será salva); null = inválida para o tipo */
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
      if (!/^[1-9]{2}(9\d{8}|[2-8]\d{7})$/.test(d)) return null
      return `+55${d}`
    }
    case 'random': {
      const u = v.toLowerCase()
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(u) ? u : null
    }
  }
}

/** Chave formatada para leitura (CPF/CNPJ/celular com máscara) */
export function formatPixKey(type: PixKeyType, key: string): string {
  if (type === 'cpf' && key.length === 11) return key.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
  if (type === 'cnpj' && key.length === 14) return key.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5')
  if (type === 'phone' && /^\+55\d{10,11}$/.test(key)) {
    const d = key.slice(3)
    return `(${d.slice(0, 2)}) ${d.length === 11 ? `${d.slice(2, 7)}-${d.slice(7)}` : `${d.slice(2, 6)}-${d.slice(6)}`}`
  }
  return key
}

/** Problemas do Pix de uma profissional (para mostrar no formulário) */
export function pixProblems(pix: { keyType: PixKeyType; key: string; receiverName: string; city: string }): {
  key?: string
  receiverName?: string
  city?: string
} {
  const out: { key?: string; receiverName?: string; city?: string } = {}
  if (!pix.key.trim()) out.key = 'Informe a chave Pix.'
  else if (!normalizePixKey(pix.keyType, pix.key)) {
    const label = PIX_KEY_TYPES.find((t) => t.value === pix.keyType)?.label ?? pix.keyType
    out.key = `Chave inválida para o tipo ${label}.`
  }
  if (!pix.receiverName.trim()) out.receiverName = 'Informe o nome do recebedor.'
  else if (pix.receiverName.trim().length > 25) out.receiverName = 'Até 25 caracteres.'
  if (!pix.city.trim()) out.city = 'Informe a cidade.'
  else if (pix.city.trim().length > 15) out.city = 'Até 15 caracteres.'
  return out
}
