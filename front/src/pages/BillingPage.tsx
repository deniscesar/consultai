import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type SchedulingSettings, type SettingsResponse, type WhatsAppSettings } from '../api'
import { Alert, Badge, Card, ConfirmDialog, ErrorAlert, PageHeader, Spinner } from '../components/ui'
import { formatPixKey, PIX_KEY_TYPES } from '../pix'

// ---------------------------------------------------------------- tipos

type BillingResult = 'sent' | 'would_send' | 'failed'

interface BillingReport {
  runAt: string
  dryRun: boolean
  professional: { id: string; name: string }
  counts: Record<BillingResult, number>
  amount: number
  items: { name: string; amount: number; dueDate: string; phoneEnd: string; result: BillingResult; reason?: string }[]
  error?: string
}

interface ChargeRecord {
  at: string
  name: string
  phoneEnd: string
  amount: number
  dueDate: string
  professionalId: string
  professionalName: string
}

interface BillingStatus {
  running: boolean
  progress: {
    professional: { id: string; name: string }
    total: number
    done: number
    counts: Record<BillingResult, number>
  } | null
  history: ChargeRecord[]
  lastRun: BillingReport | null
}

/** Uma linha do formulário (como digitada) */
interface Row {
  key: number
  name: string
  phone: string
  amount: string
  dueDate: string
}

// ---------------------------------------------------------------- utilidades

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const formatDate = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/')
const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })

/** "1.234,56", "1234.56", "350" -> número; null se inválido */
function parseAmount(v: string): number | null {
  const t = v.replace(/[R$\s]/g, '')
  if (!t) return null
  const normalized = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t
  const n = Number(normalized)
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

const phoneDigits = (v: string) => v.replace(/\D/g, '')
const validPhone = (v: string) => /^(55)?[1-9]{2}9?\d{8}$/.test(phoneDigits(v))

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function daysLate(dueDate: string): number {
  return Math.max(0, Math.round((Date.parse(todayIso()) - Date.parse(dueDate)) / 86400_000))
}

type RowProblems = { name?: string; phone?: string; amount?: string; dueDate?: string }

function rowProblems(r: Row): RowProblems {
  const out: RowProblems = {}
  if (!r.name.trim()) out.name = 'Informe o nome.'
  if (!validPhone(r.phone)) out.phone = r.phone.trim() ? 'Use DDD + número.' : 'Informe o celular.'
  if (parseAmount(r.amount) === null) out.amount = r.amount.trim() ? 'Valor inválido.' : 'Informe o valor.'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.dueDate)) out.dueDate = 'Informe o vencimento.'
  return out
}
const isEmpty = (r: Row) => !r.name.trim() && !r.phone.trim() && !r.amount.trim()

const RESULT: Record<BillingResult, { label: string; tone: 'ok' | 'info' | 'danger' }> = {
  sent: { label: 'Enviada', tone: 'ok' },
  would_send: { label: 'Será enviada', tone: 'info' },
  failed: { label: 'Falhou', tone: 'danger' },
}

/** Mesma regra do whatsapp-service: " com *{x}*" some quando a variável está vazia */
function renderTemplate(template: string, vars: Record<string, string | undefined>): string {
  return template
    .replace(/\s+(com|na|no|em)\s+\*\{(\w+)\}\*/g, (m, _w, name: string) => (vars[name] ? m : ''))
    .replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? (vars[name] ?? '') : m))
}

function WhatsAppText({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*[^*\n]+\*)/g)
        .map((p, i) =>
          p.startsWith('*') && p.endsWith('*') && p.length > 2 ? <strong key={i}>{p.slice(1, -1)}</strong> : p,
        )}
    </>
  )
}

let nextKey = 1
const newRow = (): Row => ({ key: nextKey++, name: '', phone: '', amount: '', dueDate: todayIso() })

// ---------------------------------------------------------------- página

export function BillingPage() {
  const queryClient = useQueryClient()
  const scheduling = useQuery({
    queryKey: ['settings', 'scheduling'],
    queryFn: () => api.get<SettingsResponse<SchedulingSettings>>('/api/settings/scheduling'),
  })
  const whatsappSettings = useQuery({
    queryKey: ['settings', 'whatsapp'],
    queryFn: () => api.get<SettingsResponse<WhatsAppSettings>>('/api/settings/whatsapp'),
  })
  const status = useQuery({
    queryKey: ['billing-status'],
    queryFn: () => api.get<BillingStatus>('/api/billing/status'),
    refetchInterval: (q) => (q.state.data?.running ? 3000 : 30_000),
  })

  // profissionais em ordem alfabética; quem cobra precisa ter Pix
  const professionals = useMemo(
    () =>
      [...(scheduling.data?.settings.professionals ?? [])].sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }),
      ),
    [scheduling.data],
  )
  const withPix = professionals.filter((p) => p.pix)
  const [picked, setPicked] = useState<number | null>(null)
  const professional = professionals.find((p) => p.id === picked && p.pix) ?? withPix[0] ?? null
  const pix = professional?.pix ?? null

  const [rows, setRows] = useState<Row[]>(() => [newRow()])
  const [touched, setTouched] = useState(false)
  const [confirm, setConfirm] = useState(false)

  const filled = rows.filter((r) => !isEmpty(r))
  const valid = filled.length > 0 && filled.every((r) => Object.keys(rowProblems(r)).length === 0)
  const total = filled.reduce((s, r) => s + (parseAmount(r.amount) ?? 0), 0)
  const items = filled.map((r) => ({
    name: r.name.trim(),
    phone: phoneDigits(r.phone),
    amount: parseAmount(r.amount) ?? 0,
    dueDate: r.dueDate,
  }))

  const update = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))

  const body = (dryRun: boolean) => ({ dryRun, professionalId: String(professional?.id ?? ''), items })
  const preview = useMutation({ mutationFn: () => api.post<BillingReport>('/api/billing/run', body(true)) })
  const send = useMutation({
    mutationFn: () => api.post<{ started: boolean }>('/api/billing/run', body(false)),
    onSuccess: () => {
      setConfirm(false)
      setRows([newRow()])
      setTouched(false)
      preview.reset()
      void queryClient.invalidateQueries({ queryKey: ['billing-status'] })
    },
  })

  const running = !!status.data?.running
  const progress = status.data?.progress
  const last = status.data?.lastRun
  const history = status.data?.history ?? []
  const intervalSec = whatsappSettings.data?.settings.sendIntervalSeconds ?? 60
  const etaMin = Math.max(1, Math.ceil((items.length * intervalSec) / 60))
  const template = whatsappSettings.data?.settings.messages.billing ?? ''
  const sample = filled[0]
  const keyLabel = pix ? PIX_KEY_TYPES.find((t) => t.value === pix.keyType)?.label : ''

  function tryAction(action: () => void) {
    setTouched(true)
    if (valid && pix) action()
  }

  return (
    <div className="stack">
      <PageHeader
        title="Cobrança"
        description="Informe os dados de cada cobrança e envie pelo WhatsApp, com a chave Pix da profissional que está cobrando."
      />

      {running && progress && (
        <Card title="Enviando cobranças">
          <div className="stack" style={{ gap: 8 }}>
            <span className="small">
              {progress.done} de {progress.total} · Pix de <strong>{progress.professional.name}</strong> · uma mensagem a
              cada {intervalSec}s
            </span>
            <div className="progress">
              <div style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
            </div>
          </div>
        </Card>
      )}

      <div className="grid-2">
        <Card title="Quem está cobrando" actions={<Link to="/configuracoes/profissionais">Configurar Pix</Link>}>
          <div className="stack" style={{ gap: 12 }}>
            {scheduling.isPending ? (
              <Spinner />
            ) : withPix.length === 0 ? (
              <Alert tone="warn">
                Nenhuma profissional com chave Pix. Cadastre em{' '}
                <Link to="/configuracoes/profissionais">Configurações → Profissionais</Link>.
              </Alert>
            ) : (
              <>
                <select
                  className="input"
                  value={professional?.id ?? ''}
                  onChange={(e) => setPicked(Number(e.target.value))}
                  aria-label="Profissional que cobra"
                >
                  {professionals.map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.pix}>
                      {p.name}
                      {!p.pix && ' (sem Pix)'}
                    </option>
                  ))}
                </select>
                {pix && (
                  <div className="pix-summary">
                    <div>
                      <span className="muted small">Chave Pix ({keyLabel})</span>
                      <strong>{formatPixKey(pix.keyType, pix.key)}</strong>
                    </div>
                    <div>
                      <span className="muted small">Recebedor</span>
                      <strong>{pix.receiverName}</strong>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </Card>

        <Card title="Prévia da mensagem" actions={<Link to="/configuracoes/mensagens">Editar texto</Link>}>
          {!template ? (
            <Spinner />
          ) : (
            <div className="wa-preview">
              <div className="wa-bubble">
                <WhatsAppText
                  text={renderTemplate(template, {
                    nome: (sample?.name.trim() || 'Maria').split(/\s+/)[0],
                    valor: brl(parseAmount(sample?.amount ?? '') ?? 350),
                    vencimento: formatDate(sample?.dueDate || todayIso()),
                    dias: String(daysLate(sample?.dueDate || todayIso())),
                    clinica: whatsappSettings.data?.settings.clinicName,
                    profissional: professional?.name,
                    recebedor: pix?.receiverName ?? '—',
                  })}
                />
                {pix && (
                  <div className="wa-footer">
                    Pix ({keyLabel?.toLowerCase()}): {formatPixKey(pix.keyType, pix.key)} · {pix.receiverName}
                  </div>
                )}
              </div>
              <div className="wa-buttons">
                <span>📋 Copiar chave Pix</span>
              </div>
            </div>
          )}
          <p className="muted small" style={{ marginTop: 8 }}>
            {sample?.name.trim()
              ? `Exemplo com os dados de ${sample.name.trim().split(/\s+/)[0]}.`
              : 'Exemplo com dados fictícios.'}
          </p>
        </Card>
      </div>

      <Card title="Cobranças a enviar">
        <div className="stack">
          <div className="charge-rows">
            <div className="charge-row charge-head" aria-hidden="true">
              <span>Paciente</span>
              <span>Celular (com DDD)</span>
              <span>Valor (R$)</span>
              <span>Vencimento</span>
              <span />
            </div>
            {rows.map((r, idx) => {
              const p: RowProblems = touched && !isEmpty(r) ? rowProblems(r) : {}
              return (
                <div key={r.key} className="charge-row">
                  <label>
                    <span className="charge-label">Paciente</span>
                    <input
                      className={`input${p.name ? ' invalid' : ''}`}
                      value={r.name}
                      maxLength={80}
                      placeholder="Nome do paciente"
                      onChange={(e) => update(r.key, { name: e.target.value })}
                    />
                    {p.name && <span className="field-error">{p.name}</span>}
                  </label>
                  <label>
                    <span className="charge-label">Celular (com DDD)</span>
                    <input
                      className={`input${p.phone ? ' invalid' : ''}`}
                      value={r.phone}
                      inputMode="tel"
                      placeholder="(11) 91234-5678"
                      onChange={(e) => update(r.key, { phone: e.target.value })}
                    />
                    {p.phone && <span className="field-error">{p.phone}</span>}
                  </label>
                  <label>
                    <span className="charge-label">Valor (R$)</span>
                    <input
                      className={`input${p.amount ? ' invalid' : ''}`}
                      value={r.amount}
                      inputMode="decimal"
                      placeholder="350,00"
                      onChange={(e) => update(r.key, { amount: e.target.value })}
                    />
                    {p.amount && <span className="field-error">{p.amount}</span>}
                  </label>
                  <label>
                    <span className="charge-label">Vencimento</span>
                    <input
                      type="date"
                      className={`input${p.dueDate ? ' invalid' : ''}`}
                      value={r.dueDate}
                      onChange={(e) => update(r.key, { dueDate: e.target.value })}
                    />
                    {p.dueDate && <span className="field-error">{p.dueDate}</span>}
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm charge-remove"
                    aria-label={`Remover linha ${idx + 1}`}
                    onClick={() => setRows((rs) => (rs.length === 1 ? [newRow()] : rs.filter((x) => x.key !== r.key)))}
                  >
                    Remover
                  </button>
                </div>
              )
            })}
          </div>
          <div>
            <button className="btn btn-sm" type="button" onClick={() => setRows((rs) => [...rs, newRow()])}>
              + Adicionar paciente
            </button>
          </div>

          <div className="billing-bar">
            <div className="small">
              {filled.length > 0 ? (
                <>
                  <strong>{filled.length}</strong> cobrança(s) · <strong>{brl(total)}</strong>
                  <span className="muted"> · cerca de {etaMin} min para enviar</span>
                </>
              ) : (
                <span className="muted">Preencha ao menos uma cobrança.</span>
              )}
            </div>
            <div className="row">
              <button
                className="btn"
                disabled={filled.length === 0 || !pix || preview.isPending}
                onClick={() => tryAction(() => preview.mutate())}
              >
                {preview.isPending ? <Spinner /> : 'Ver prévia'}
              </button>
              <button
                className="btn btn-primary"
                disabled={filled.length === 0 || !pix || running}
                onClick={() => tryAction(() => setConfirm(true))}
              >
                Enviar cobrança{filled.length > 0 && ` (${filled.length})`}
              </button>
            </div>
          </div>
          {touched && !valid && filled.length > 0 && <Alert tone="danger">Confira os campos destacados.</Alert>}
          <ErrorAlert error={preview.error ?? send.error} />
          {preview.data && <ReportTable report={preview.data} title="Prévia do envio" />}
        </div>
      </Card>

      {last && !running && (
        <Card title="Último envio">
          <ReportTable
            report={last}
            title={`Enviado em ${formatDateTime(last.runAt)} · Pix de ${last.professional.name}`}
          />
        </Card>
      )}

      <Card title="Histórico de cobranças">
        {history.length === 0 ? (
          <p className="muted">Nenhuma cobrança enviada ainda.</p>
        ) : (
          <div className="logs-scroll">
            <table className="logs-table">
              <thead>
                <tr>
                  <th>Enviada em</th>
                  <th>Paciente</th>
                  <th style={{ textAlign: 'right' }}>Valor</th>
                  <th>Vencimento</th>
                  <th>Pix de</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h, i) => (
                  <tr key={`${h.at}-${i}`}>
                    <td className="time">{formatDateTime(h.at)}</td>
                    <td>
                      {h.name}
                      <div className="muted small">cel. …{h.phoneEnd}</div>
                    </td>
                    <td style={{ textAlign: 'right' }}>{brl(h.amount)}</td>
                    <td>{formatDate(h.dueDate)}</td>
                    <td>{h.professionalName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirm}
        title={`Enviar ${filled.length} cobrança(s)?`}
        confirmLabel="Enviar"
        busy={send.isPending}
        onConfirm={() => send.mutate()}
        onCancel={() => setConfirm(false)}
      >
        <p>
          Os pacientes informados vão receber a mensagem de cobrança no WhatsApp, com a chave Pix de{' '}
          <strong>{professional?.name}</strong>, totalizando <strong>{brl(total)}</strong>.
        </p>
        <p className="small">
          Uma mensagem a cada {intervalSec}s: leva cerca de {etaMin} minuto(s). Você pode sair da página; o envio
          continua.
        </p>
      </ConfirmDialog>
    </div>
  )
}

function ReportTable({ report, title }: { report: BillingReport; title: string }) {
  const c = report.counts
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong className="small">{title}</strong>
        <div className="row" style={{ gap: 6 }}>
          {report.dryRun ? (
            <Badge tone="info">{c.would_send} será(ão) enviada(s)</Badge>
          ) : (
            <Badge tone="ok">{c.sent} enviada(s)</Badge>
          )}
          {c.failed > 0 && <Badge tone="danger">{c.failed} com falha</Badge>}
          <Badge>{brl(report.amount)}</Badge>
        </div>
      </div>
      {report.error && <Alert tone="danger">{report.error}</Alert>}
      <div className="table-scroll">
        <table className="logs-table">
          <thead>
            <tr>
              <th>Paciente</th>
              <th style={{ textAlign: 'right' }}>Valor</th>
              <th>Vencimento</th>
              <th>Situação</th>
            </tr>
          </thead>
          <tbody>
            {report.items.map((i, idx) => (
              <tr key={idx}>
                <td>
                  {i.name}
                  <div className="muted small">cel. …{i.phoneEnd}</div>
                </td>
                <td style={{ textAlign: 'right' }}>{brl(i.amount)}</td>
                <td>{formatDate(i.dueDate)}</td>
                <td>
                  <Badge tone={RESULT[i.result].tone}>{RESULT[i.result].label}</Badge>
                  {i.reason && <div className="muted small">{i.reason}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
