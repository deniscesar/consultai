/**
 * Normaliza um telefone para o formato que o WhatsApp usa: só dígitos, com DDI.
 * Números brasileiros sem DDI (10 ou 11 dígitos, ex.: "(11) 98765-4321") recebem "55".
 * Retorna null se o número não parecer válido.
 */
export function normalizePhone(input: string): string | null {
  const digits = input.replace(/\D/g, '')
  const withCountry = digits.length === 10 || digits.length === 11 ? `55${digits}` : digits
  return withCountry.length >= 12 && withCountry.length <= 15 ? withCountry : null
}

/** "5511987654321@s.whatsapp.net" -> "5511987654321" */
export function phoneFromJid(jid: string): string {
  return jid.split('@')[0]!.split(':')[0]!
}
