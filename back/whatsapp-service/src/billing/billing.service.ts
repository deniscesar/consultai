import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Logger } from 'pino'
import { localParts } from '../infra/time.js'
import type { AutoProfessional, SchedulingClient } from '../scheduling/scheduling.client.js'
import type { WhatsAppSettings } from '../settings.js'
import { renderTemplate } from '../templates/appointment-confirmation.js'
import { WhatsAppError, type WhatsAppService } from '../whatsapp/whatsapp.service.js'

export type BillingResult = 'sent' | 'would_send' | 'failed'

/** Cobrança informada no painel */
export interface BillingInput {
  /** Nome do paciente (o primeiro nome vai em {nome}) */
  name: string
  /** Celular com DDD (com ou sem 55) */
  phone: string
  /** Valor em reais */
  amount: number
  /** Vencimento YYYY-MM-DD */
  dueDate: string
}

export interface BillingReport {
  runAt: string
  dryRun: boolean
  professional: { id: string; name: string }
  counts: Record<BillingResult, number>
  /** Soma dos valores enviados (ou, na prévia, que seriam enviados) */
  amount: number
  items: {
    name: string
    amount: number
    dueDate: string
    /** Só os 4 últimos dígitos */
    phoneEnd: string
    result: BillingResult
    reason?: string
  }[]
  error?: string
}

/** Uma cobrança enviada (histórico) */
export interface ChargeRecord {
  at: string
  name: string
  phoneEnd: string
  amount: number
  dueDate: string
  professionalId: string
  professionalName: string
}

interface State {
  /** Cobranças enviadas, mais recentes primeiro */
  history: ChargeRecord[]
  lastRun: BillingReport | null
}

export class BillingRunInProgressError extends Error {
  constructor() {
    super('Já existe um envio de cobranças em andamento')
  }
}

export class BillingInputError extends Error {}

/** Cobranças guardadas no histórico */
const MAX_HISTORY = 500

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

const KEY_LABEL = { cpf: 'CPF', cnpj: 'CNPJ', email: 'e-mail', phone: 'celular', random: 'chave aleatória' } as const

/** Chave legível no rodapé (CPF/CNPJ/celular com máscara) */
function formatKey(type: keyof typeof KEY_LABEL, key: string): string {
  if (type === 'cpf' && key.length === 11) return key.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4')
  if (type === 'cnpj' && key.length === 14) return key.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5')
  if (type === 'phone' && /^\+55\d{10,11}$/.test(key)) {
    const d = key.slice(3)
    return `(${d.slice(0, 2)}) ${d.length === 11 ? `${d.slice(2, 7)}-${d.slice(7)}` : `${d.slice(2, 6)}-${d.slice(6)}`}`
  }
  return key
}

/**
 * Cobrança com disparo manual: o painel informa os dados de cada cobrança (paciente,
 * celular, valor, vencimento) e a profissional que cobra — a chave Pix dela vai na
 * mensagem, com o botão "Copiar chave Pix". As mensagens vão pela fila em massa do
 * WhatsApp (mesmo intervalo das confirmações) e cada envio fica no histórico.
 */
export class BillingService {
  private state: State
  private running = false
  private current: { report: BillingReport; total: number } | null = null
  private readonly log: Logger

  constructor(
    private readonly deps: {
      whatsapp: WhatsAppService
      scheduling: SchedulingClient
      settings: () => WhatsAppSettings
      statePath: string
      timeZone: string
      logger: Logger
    },
  ) {
    this.log = deps.logger.child({ module: 'billing' })
    this.state = this.load()
  }

  status() {
    return {
      running: this.running,
      progress: this.current
        ? {
            professional: this.current.report.professional,
            total: this.current.total,
            done: this.current.report.items.length,
            counts: this.current.report.counts,
          }
        : null,
      history: this.state.history,
      lastRun: this.state.lastRun,
    }
  }

  /** Começa o envio em segundo plano (pode levar muitos minutos); acompanhe por status() */
  startRun(opts: { professionalId: string; items: BillingInput[] }): void {
    if (this.running) throw new BillingRunInProgressError()
    this.run({ ...opts, dryRun: false }).catch((err) => this.log.error({ err }, 'Erro no envio de cobranças'))
  }

  async run({
    professionalId,
    items,
    dryRun,
  }: {
    professionalId: string
    items: BillingInput[]
    dryRun: boolean
  }): Promise<BillingReport> {
    if (this.running) throw new BillingRunInProgressError()
    if (items.length === 0) throw new BillingInputError('Informe ao menos uma cobrança')
    const professional = await this.requirePixProfessional(professionalId)
    this.running = true
    try {
      const report = await this.execute(professional, items, dryRun)
      if (!dryRun) {
        this.state.lastRun = report
        this.save()
      }
      return report
    } finally {
      this.running = false
      this.current = null
    }
  }

  // ---------------------------------------------------------------- envio

  private async execute(professional: AutoProfessional, items: BillingInput[], dryRun: boolean): Promise<BillingReport> {
    const report: BillingReport = {
      runAt: new Date().toISOString(),
      dryRun,
      professional: { id: String(professional.id), name: professional.name },
      counts: { sent: 0, would_send: 0, failed: 0 },
      amount: 0,
      items: [],
    }
    const settings = this.deps.settings()
    this.log.info({ dryRun, professional: professional.name, total: items.length }, 'Iniciando envio de cobranças')

    if (!dryRun) this.current = { report, total: items.length }
    for (const item of items) {
      const phoneEnd = item.phone.replace(/\D/g, '').slice(-4)
      const entry: BillingReport['items'][number] = {
        name: item.name,
        amount: item.amount,
        dueDate: item.dueDate,
        phoneEnd,
        result: dryRun ? 'would_send' : 'sent',
      }

      if (!dryRun) {
        try {
          await this.deps.whatsapp.send(item.phone, this.buildMessage(item, professional, settings), { bulk: true })
          this.state.history.unshift({
            at: new Date().toISOString(),
            name: item.name,
            phoneEnd,
            amount: item.amount,
            dueDate: item.dueDate,
            professionalId: String(professional.id),
            professionalName: professional.name,
          })
          this.state.history.length = Math.min(this.state.history.length, MAX_HISTORY)
          this.save() // grava a cada envio
        } catch (err) {
          entry.result = 'failed'
          entry.reason =
            err instanceof WhatsAppError
              ? err.code === 'NOT_ON_WHATSAPP'
                ? 'O número não tem WhatsApp'
                : err.code === 'INVALID_PHONE'
                  ? 'Celular inválido'
                  : err.message
              : 'Erro ao enviar'
          this.log.error({ err, phoneEnd }, 'Falha ao enviar cobrança')
        }
      }
      if (entry.result !== 'failed') report.amount += entry.amount
      report.counts[entry.result]++
      report.items.push(entry)
    }

    this.log.info(
      { dryRun, professional: professional.name, counts: report.counts, amount: report.amount },
      'Envio de cobranças concluído',
    )
    return report
  }

  /** Mensagem com o texto configurado e o botão "Copiar chave Pix" da profissional */
  buildMessage(item: BillingInput, professional: AutoProfessional, settings: WhatsAppSettings) {
    const pix = professional.pix!
    const today = localParts(new Date(), this.deps.timeZone).date
    const days = Math.max(0, Math.round((Date.parse(today) - Date.parse(item.dueDate)) / 86400_000))
    const body = renderTemplate(settings.messages.billing, {
      nome: item.name.trim().split(/\s+/)[0],
      valor: brl(item.amount),
      vencimento: item.dueDate.split('-').reverse().join('/'),
      dias: String(days),
      clinica: settings.clinicName,
      profissional: professional.name,
      recebedor: pix.receiverName,
    })
    return {
      interactive: {
        body,
        // a chave também vai no texto: aparece mesmo onde o botão não aparece
        footer: `Pix (${KEY_LABEL[pix.keyType]}): ${formatKey(pix.keyType, pix.key)} · ${pix.receiverName}`,
        nativeFlow: {
          buttons: [{ type: 'cta_copy' as const, text: 'Copiar chave Pix', code: pix.key }],
        },
      },
    }
  }

  private async requirePixProfessional(professionalId: string): Promise<AutoProfessional> {
    const list = await this.deps.scheduling.professionals()
    const p = list.find((x) => String(x.id) === professionalId)
    if (!p) throw new BillingInputError('Profissional não encontrada')
    if (!p.pix) throw new BillingInputError(`${p.name} não tem chave Pix cadastrada (Configurações → Profissionais)`)
    return p
  }

  private load(): State {
    try {
      const s = JSON.parse(readFileSync(this.deps.statePath, 'utf8')) as Partial<State>
      return { history: Array.isArray(s.history) ? s.history : [], lastRun: s.lastRun ?? null }
    } catch {
      return { history: [], lastRun: null }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.deps.statePath), { recursive: true })
    const tmp = `${this.deps.statePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.state, null, 2))
    renameSync(tmp, this.deps.statePath)
  }
}
