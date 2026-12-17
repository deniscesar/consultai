import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  api,
  type ConfirmationResult,
  type ConfirmationRunReport,
  type ConfirmationsStatus,
  type Professional,
  type SchedulingSettings,
  type SettingsResponse,
} from '../api'
import { Alert, Badge, Card, ConfirmDialog, ErrorAlert, PageHeader, Spinner } from '../components/ui'

const RESULT: Record<ConfirmationResult, { label: string; tone: 'ok' | 'info' | 'neutral' | 'warn' | 'danger' }> = {
  sent: { label: 'Enviada', tone: 'ok' },
  would_send: { label: 'Será enviada', tone: 'info' },
  already_sent: { label: 'Já enviada', tone: 'neutral' },
  skipped: { label: 'Não enviada', tone: 'warn' },
  failed: { label: 'Falhou', tone: 'danger' },
}

/** "2027-01-11" -> "segunda-feira, 11/01/2027" */
function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

/** Texto das profissionais de um envio: escolhidas, ou "todas as ativas" */
function professionalsLabel(ids: string[] | null | undefined, list: Professional[]): string {
  if (!ids?.length) return 'todas as profissionais ativas'
  return ids.map((id) => list.find((p) => String(p.id) === id)?.name ?? `ID ${id}`).join(', ')
}

function ReportTable({ report }: { report: ConfirmationRunReport }) {
  if (report.items.length === 0) {
    return <p className="muted">Nenhuma consulta em {formatDay(report.targetDate)}.</p>
  }
  return (
    <div className="logs-scroll">
      <div className="table-scroll">
        <table className="logs-table">
          <thead>
            <tr>
              <th style={{ width: 80 }}>Horário</th>
              <th>Paciente</th>
              <th>Profissional</th>
              <th style={{ width: 110 }}>Celular</th>
              <th style={{ width: 130 }}>Situação</th>
              <th>Observação</th>
            </tr>
          </thead>
          <tbody>
            {report.items.map((i) => (
              <tr key={i.appointmentId}>
                <td className="time">{formatTime(i.start)}</td>
                <td>{i.patientName}</td>
                <td className="muted small">{i.professionalName ?? '—'}</td>
                <td className="time">{i.phoneEnd ? `…${i.phoneEnd}` : '—'}</td>
                <td>
                  <Badge tone={RESULT[i.result].tone}>{RESULT[i.result].label}</Badge>
                </td>
                <td className="muted small">{i.reason ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Counts({ report }: { report: ConfirmationRunReport }) {
  const order: ConfirmationResult[] = ['sent', 'would_send', 'already_sent', 'skipped', 'failed']
  return (
    <div className="row">
      {order
        .filter((k) => report.counts[k] > 0)
        .map((k) => (
          <Badge key={k} tone={RESULT[k].tone}>
            {report.counts[k]} {RESULT[k].label.toLowerCase()}
          </Badge>
        ))}
    </div>
  )
}

export function ConfirmationsPage() {
  const queryClient = useQueryClient()
  const [confirmSend, setConfirmSend] = useState(false)
  /** '' = todas as ativas; senão o id da profissional */
  const [professionalId, setProfessionalId] = useState('')

  const schedulingSettings = useQuery({
    queryKey: ['settings', 'scheduling'],
    queryFn: () => api.get<SettingsResponse<SchedulingSettings>>('/api/settings/scheduling'),
  })
  const professionals = schedulingSettings.data?.settings.professionals ?? []
  const activeProfessionals = professionals.filter((p) => p.active)
  const runBody = (dryRun: boolean) => ({ dryRun, ...(professionalId ? { professionalIds: [professionalId] } : {}) })

  const status = useQuery({
    queryKey: ['confirmations'],
    queryFn: () => api.get<ConfirmationsStatus>('/api/confirmations'),
    refetchInterval: (q) => (q.state.data?.running ? 3000 : 30_000),
  })

  const preview = useMutation({
    mutationFn: () => api.post<ConfirmationRunReport>('/api/confirmations/run', runBody(true)),
  })

  const send = useMutation({
    mutationFn: () => api.post<{ started: boolean }>('/api/confirmations/run', runBody(false)),
    onSuccess: () => {
      setConfirmSend(false)
      preview.reset()
      void queryClient.invalidateQueries({ queryKey: ['confirmations'] })
    },
  })

  const s = status.data
  const last = s?.lastRun

  return (
    <div className="stack">
      <PageHeader
        title="Confirmações"
        description="De segunda a sexta, o sistema envia as confirmações das consultas do próximo dia útil (na sexta, as de segunda)."
      />
      <ErrorAlert error={status.error} />

      <div className="grid-2">
        <Card title="Envio automático" actions={<Link to="/configuracoes/profissionais">Alterar</Link>}>
          {!s ? (
            <Spinner />
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              {s.running && (
                <div>
                  <Badge tone="info">
                    <Spinner /> Enviando…
                  </Badge>
                </div>
              )}
              {s.configError && <Alert tone="warn">{s.configError}</Alert>}
              {s.professionals.length === 0 ? (
                <p className="muted small">Nenhuma profissional cadastrada. Cadastre em Configurações → Atendimento.</p>
              ) : (
                <div className="table-scroll">
                  <table className="logs-table">
                    <thead>
                      <tr>
                        <th>Profissional</th>
                        <th>Envio automático</th>
                        <th>Próximo envio</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...s.professionals]
                        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
                        .map((p) => (
                          <tr key={p.id}>
                            <td>
                              {p.name}
                              {!p.active && <span className="muted small"> (desativada)</span>}
                            </td>
                            <td>
                              {p.enabled ? (
                                <Badge tone="ok" dot>
                                  Seg–sex às {p.time}
                                </Badge>
                              ) : (
                                <Badge dot>Desligado</Badge>
                              )}
                            </td>
                            <td className="small">{p.nextRunAt ? formatDateTime(p.nextRunAt) : '—'}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
              {s.professionals.length > 0 && !s.professionals.some((p) => p.enabled) && (
                <p className="muted small">Nenhuma confirmação será enviada automaticamente até o envio ser ligado.</p>
              )}
            </div>
          )}
        </Card>

        <Card title="Enviar agora">
          <div className="stack">
            <p className="muted small">
              Envia agora as confirmações do próximo dia útil. Consultas que já receberam a mensagem não recebem de
              novo.
            </p>
            <label className="stack" style={{ gap: 4 }}>
              <span className="small">Profissional</span>
              <select
                className="input input-sm"
                value={professionalId}
                onChange={(e) => {
                  setProfessionalId(e.target.value)
                  preview.reset()
                }}
              >
                <option value="">
                  Todas as ativas
                  {activeProfessionals.length > 0 && ` (${activeProfessionals.map((p) => p.name).join(', ')})`}
                </option>
                {professionals.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                    {!p.active && ' (desativada)'}
                  </option>
                ))}
              </select>
            </label>
            {professionals.length > 0 && activeProfessionals.length === 0 && !professionalId && (
              <Alert tone="warn">Nenhuma profissional ativa. Escolha uma acima ou ative nas Configurações.</Alert>
            )}
            <div className="row">
              <button className="btn" onClick={() => preview.mutate()} disabled={preview.isPending || s?.running}>
                {preview.isPending ? <Spinner /> : 'Ver prévia'}
              </button>
              <button
                className="btn btn-primary"
                onClick={() => setConfirmSend(true)}
                disabled={send.isPending || s?.running}
              >
                Enviar agora
              </button>
            </div>
            <ErrorAlert error={preview.error} />
          </div>
        </Card>
      </div>

      {s?.progress && (
        <Card title={`Enviando confirmações — consultas de ${formatDay(s.progress.targetDate)}`}>
          <div className="stack" style={{ gap: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>
                <strong>
                  {s.progress.done} de {s.progress.total}
                </strong>{' '}
                consultas processadas — {professionalsLabel(s.progress.professionalIds, professionals)}
              </span>
              <Spinner />
            </div>
            <div className="progress">
              <div style={{ width: `${s.progress.total ? (s.progress.done / s.progress.total) * 100 : 0}%` }} />
            </div>
            <p className="muted small">
              {s.progress.counts.sent} enviada(s) até agora. Há um intervalo de pelo menos 1 minuto entre as mensagens,
              então{' '}
              {(() => {
                const left = s.progress.total - s.progress.done
                return left > 0 ? `faltam cerca de ${left} minuto(s).` : 'está terminando.'
              })()}{' '}
              Pode fechar esta página: o envio continua.
            </p>
          </div>
        </Card>
      )}

      {preview.data && (
        <Card
          title={`Prévia — ${professionalsLabel(preview.data.professionalIds, professionals)} — consultas de ${formatDay(preview.data.targetDate)}`}
          actions={
            <button className="btn btn-sm" onClick={() => preview.reset()}>
              Fechar
            </button>
          }
        >
          <div className="stack">
            {preview.data.error ? <Alert tone="danger">{preview.data.error}</Alert> : <Counts report={preview.data} />}
            <ReportTable report={preview.data} />
          </div>
        </Card>
      )}

      <Card title="Último envio">
        {!s ? (
          <Spinner />
        ) : !last ? (
          <p className="muted">Nenhum envio feito ainda.</p>
        ) : (
          <div className="stack">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>
                {last.trigger === 'auto' ? 'Automático' : 'Manual'} em <strong>{formatDateTime(last.runAt)}</strong> —
                consultas de <strong>{formatDay(last.targetDate)}</strong> —{' '}
                {professionalsLabel(last.professionalIds, professionals)}
              </span>
              <Counts report={last} />
            </div>
            {last.error && <Alert tone="danger">{last.error}</Alert>}
            {last.counts.failed > 0 && (
              <Alert tone="warn">
                Algumas mensagens falharam. Elas serão tentadas de novo no próximo envio; veja os detalhes em{' '}
                <Link to="/logs">Logs</Link>.
              </Alert>
            )}
            <ReportTable report={last} />
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmSend}
        title="Enviar confirmações agora?"
        confirmLabel="Enviar"
        busy={send.isPending}
        onConfirm={() => send.mutate()}
        onCancel={() => setConfirmSend(false)}
      >
        <p>
          Os pacientes das consultas do próximo dia útil de{' '}
          <strong>{professionalsLabel(professionalId ? [professionalId] : null, professionals)}</strong> vão receber a
          mensagem de confirmação no WhatsApp, uma por vez, com intervalo de pelo menos 1 minuto.
          {preview.data && ` Pela prévia, serão ${preview.data.counts.would_send} mensagem(ns).`}
        </p>
        {send.error ? <ErrorAlert error={send.error} /> : null}
      </ConfirmDialog>
    </div>
  )
}
