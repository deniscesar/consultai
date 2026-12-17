import { useQuery } from '@tanstack/react-query'
import { Fragment, useMemo, useState } from 'react'
import { api, type LogEntry, type LogsResponse } from '../api'
import { Alert, Badge, Card, ErrorAlert, PageHeader, Spinner } from '../components/ui'

const SERVICES = [
  { value: 'all', label: 'Todos os serviços' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'scheduling', label: 'Agendamentos (Simples Dental)' },
  { value: 'gateway', label: 'Painel (gateway)' },
]

const LEVELS = [
  { value: 20, label: 'Tudo (inclui depuração)' },
  { value: 30, label: 'Informações e acima' },
  { value: 40, label: 'Avisos e erros' },
  { value: 50, label: 'Só erros' },
]

const LEVEL_INFO: Record<number, { label: string; tone: 'neutral' | 'info' | 'warn' | 'danger' }> = {
  10: { label: 'trace', tone: 'neutral' },
  20: { label: 'debug', tone: 'neutral' },
  30: { label: 'info', tone: 'info' },
  40: { label: 'aviso', tone: 'warn' },
  50: { label: 'erro', tone: 'danger' },
  60: { label: 'fatal', tone: 'danger' },
}

const SERVICE_LABEL: Record<string, string> = { whatsapp: 'WhatsApp', scheduling: 'Agendamentos', gateway: 'Painel' }

/** Requisições HTTP rotineiras: escondidas por padrão para não poluir */
const HTTP_NOISE = new Set(['incoming request', 'request completed'])

function formatTime(ms: number): string {
  const d = new Date(ms)
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('pt-BR')}`
}

/** Campos além de hora/nível/mensagem/serviço, para o detalhe */
function details(e: LogEntry): Record<string, unknown> {
  const { time: _t, level: _l, msg: _m, service: _s, ...rest } = e
  return rest
}

/** Resumo curto dos campos mais úteis, exibido ao lado da mensagem */
function summary(e: LogEntry): string {
  const err = e.err as { message?: string } | undefined
  if (err?.message) return err.message
  const pick = ['appointmentId', 'action', 'status', 'buttonId', 'code']
  return pick
    .filter((k) => e[k] !== undefined)
    .map((k) => `${k}=${String(e[k])}`)
    .join('  ')
}

export function LogsPage() {
  const [service, setService] = useState('all')
  const [minLevel, setMinLevel] = useState(30)
  const [search, setSearch] = useState('')
  const [hideHttp, setHideHttp] = useState(true)
  const [auto, setAuto] = useState(true)
  const [open, setOpen] = useState<string | null>(null)

  const logs = useQuery({
    queryKey: ['logs', service, minLevel],
    queryFn: () => api.get<LogsResponse>(`/api/logs?service=${service}&minLevel=${minLevel}&limit=500`),
    refetchInterval: auto ? 5000 : false,
  })

  const entries = useMemo(() => {
    const term = search.trim().toLowerCase()
    return (logs.data?.entries ?? []).filter((e) => {
      if (hideHttp && HTTP_NOISE.has(e.msg)) return false
      if (term && !JSON.stringify(e).toLowerCase().includes(term)) return false
      return true
    })
  }, [logs.data, search, hideHttp])

  const counts = useMemo(() => {
    const all = logs.data?.entries ?? []
    return { errors: all.filter((e) => e.level >= 50).length, warnings: all.filter((e) => e.level === 40).length }
  }, [logs.data])

  return (
    <div className="stack">
      <PageHeader
        title="Logs"
        description="Registros recentes dos serviços, para investigar problemas no WhatsApp ou no Simples Dental."
        actions={
          <>
            {counts.errors > 0 && <Badge tone="danger">{counts.errors} erro(s)</Badge>}
            {counts.warnings > 0 && <Badge tone="warn">{counts.warnings} aviso(s)</Badge>}
          </>
        }
      />

      <Card>
        <div className="row">
          <select className="input input-sm" value={service} onChange={(e) => setService(e.target.value)} aria-label="Serviço">
            {SERVICES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <select
            className="input input-sm"
            value={minLevel}
            onChange={(e) => setMinLevel(Number(e.target.value))}
            aria-label="Nível"
          >
            {LEVELS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
          <input
            className="input input-sm"
            style={{ minWidth: 220, flex: 1 }}
            placeholder="Buscar (id da consulta, telefone, erro…)"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label className="row small" style={{ gap: 6 }}>
            <input type="checkbox" checked={hideHttp} onChange={(e) => setHideHttp(e.target.checked)} />
            Ocultar requisições HTTP
          </label>
          <label className="row small" style={{ gap: 6 }}>
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            Atualizar a cada 5s
          </label>
          <button className="btn btn-sm" onClick={() => void logs.refetch()} disabled={logs.isFetching}>
            {logs.isFetching ? <Spinner /> : 'Atualizar'}
          </button>
        </div>
      </Card>

      <ErrorAlert error={logs.error} />
      {logs.data && logs.data.unavailable.length > 0 && (
        <Alert tone="warn">
          Sem logs de: {logs.data.unavailable.map((s) => SERVICE_LABEL[s] ?? s).join(', ')} (serviço fora do ar).
        </Alert>
      )}

      <Card>
        {logs.isPending ? (
          <Spinner />
        ) : entries.length === 0 ? (
          <p className="muted">Nenhum registro com esses filtros.</p>
        ) : (
          <div className="logs-scroll">
            <table className="logs-table">
              <thead>
                <tr>
                  <th style={{ width: 150 }}>Quando</th>
                  <th style={{ width: 120 }}>Serviço</th>
                  <th style={{ width: 80 }}>Nível</th>
                  <th>Mensagem</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e, i) => {
                  const id = `${e.time}-${e.service}-${i}`
                  const lvl = LEVEL_INFO[e.level] ?? { label: String(e.level), tone: 'neutral' as const }
                  const extra = summary(e)
                  return (
                    <Fragment key={id}>
                      <tr className="log-row" onClick={() => setOpen(open === id ? null : id)}>
                        <td className="time">{formatTime(e.time)}</td>
                        <td>{SERVICE_LABEL[e.service] ?? e.service}</td>
                        <td>
                          <Badge tone={lvl.tone}>{lvl.label}</Badge>
                        </td>
                        <td className="msg">
                          {e.msg}
                          {extra && <span className="muted small"> — {extra}</span>}
                        </td>
                      </tr>
                      {open === id && (
                        <tr>
                          <td colSpan={4}>
                            <div className="stack" style={{ gap: 8 }}>
                              <pre className="log-details">{JSON.stringify(details(e), null, 2)}</pre>
                              <div>
                                <button
                                  className="btn btn-sm"
                                  onClick={() => void navigator.clipboard.writeText(JSON.stringify(e, null, 2))}
                                >
                                  Copiar registro
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="muted small">
        Os serviços guardam os últimos 2.000 registros cada, em memória. Ao reiniciar um serviço, os registros
        anteriores dele são perdidos.
      </p>
    </div>
  )
}
