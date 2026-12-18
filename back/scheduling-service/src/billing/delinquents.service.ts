import type { Logger } from 'pino'
import type { SimplesDentalClient } from '../providers/simples-dental/client.js'

/** Item de GET /dashboard/ver/pacientes?ver=PENDENTES (indicador de inadimplência) */
interface SdInadimplente {
  id: number
  nome: string
  ddi?: number | null
  celular?: string | null
  quantidadeRecebimentosVencidos: number
  valorTotalVencido: number
  dataVencimentoMaisAntiga: string | null
  diasEmAtraso: number
  etiquetas?: unknown[]
}

interface SdPage<T> {
  content: T[]
  last: boolean
  numberOfElements: number
  size: number
}

export interface Delinquent {
  patientId: string
  name: string
  /** Celular com DDI, ex.: 5535999990000 */
  phone: string | null
  overdueAmount: number
  overdueCount: number
  oldestDueDate: string | null
  daysLate: number
  tags: string[]
}

const PAGE_SIZE = 100
/** Limite de segurança: até 2.000 pacientes */
const MAX_PAGES = 20

function phoneWithCountry(celular?: string | null, ddi?: number | null): string | null {
  const digits = (celular ?? '').replace(/\D/g, '')
  if (!digits) return null
  return `${ddi ?? 55}${digits}`
}

function tagName(t: unknown): string | null {
  if (typeof t === 'string') return t
  if (t && typeof t === 'object') {
    const o = t as Record<string, unknown>
    const v = o.nome ?? o.descricao ?? o.name
    if (typeof v === 'string') return v
  }
  return null
}

/** Pacientes com recebimentos vencidos, do indicador de inadimplência do Simples Dental */
export class DelinquentsService {
  private readonly log: Logger

  constructor(
    private readonly client: SimplesDentalClient,
    logger: Logger,
  ) {
    this.log = logger.child({ module: 'delinquents' })
  }

  async list(): Promise<Delinquent[]> {
    const all: SdInadimplente[] = []
    // a API não informa o total (totalElements = -1): percorre até "last"; páginas começam em 1
    for (let page = 1; page <= MAX_PAGES; page++) {
      const query = new URLSearchParams({ pageNumber: String(page), pageSize: String(PAGE_SIZE), ver: 'PENDENTES' })
      const data = await this.client.request<SdPage<SdInadimplente>>('GET', `/dashboard/ver/pacientes?${query}`)
      all.push(...data.content)
      if (data.last || data.numberOfElements < data.size) break
      if (page === MAX_PAGES) this.log.warn({ pages: page }, 'Limite de páginas de inadimplentes atingido')
    }

    const items = all.map<Delinquent>((p) => ({
      patientId: String(p.id),
      name: p.nome,
      phone: phoneWithCountry(p.celular, p.ddi),
      overdueAmount: p.valorTotalVencido,
      overdueCount: p.quantidadeRecebimentosVencidos,
      oldestDueDate: p.dataVencimentoMaisAntiga ? p.dataVencimentoMaisAntiga.slice(0, 10) : null,
      daysLate: p.diasEmAtraso,
      tags: (p.etiquetas ?? []).map(tagName).filter((t): t is string => !!t),
    }))
    this.log.info(
      { total: items.length, amount: items.reduce((s, i) => s + i.overdueAmount, 0) },
      'Inadimplentes consultados',
    )
    return items.sort((a, b) => b.daysLate - a.daysLate)
  }
}
