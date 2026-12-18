import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type SchedulingSession, type WhatsAppConnection, type WhatsAppStatus } from '../api'
import { Alert, Badge, Card, ConfirmDialog, ErrorAlert, PageHeader, Spinner } from '../components/ui'

const STATUS: Record<WhatsAppConnection, { label: string; tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral' }> = {
  connected: { label: 'Conectado', tone: 'ok' },
  waiting_qr: { label: 'Aguardando leitura do QR code', tone: 'warn' },
  connecting: { label: 'Conectando…', tone: 'info' },
  disconnected: { label: 'Desconectado', tone: 'neutral' },
  stopped: { label: 'Parado — precisa de atenção', tone: 'danger' },
}

/** 553599990000 -> +55 35 9999-0000 */
function formatPhone(phone: string | null): string {
  if (!phone) return '—'
  const m = /^(\d{2})(\d{2})(\d{4,5})(\d{4})$/.exec(phone)
  return m ? `+${m[1]} ${m[2]} ${m[3]}-${m[4]}` : `+${phone}`
}

export function WhatsAppPage() {
  const queryClient = useQueryClient()
  const [confirmLogout, setConfirmLogout] = useState(false)

  const status = useQuery({
    queryKey: ['whatsapp-status'],
    queryFn: () => api.get<WhatsAppStatus>('/api/whatsapp/status'),
    // conectado: a cada 10s; conectando (gerando QR): a cada 1s; esperando leitura do QR: a cada 3s
    refetchInterval: (q) =>
      q.state.data?.status === 'connected' ? 10_000 : q.state.data?.status === 'connecting' ? 1_000 : 3_000,
  })

  const logout = useMutation({
    mutationFn: () => api.post<WhatsAppStatus>('/api/whatsapp/logout'),
    onSuccess: (next) => {
      setConfirmLogout(false)
      // a resposta já traz o novo status (com o QR code): mostra na hora
      if (next && 'status' in next) queryClient.setQueryData(['whatsapp-status'], next)
      void queryClient.invalidateQueries({ queryKey: ['whatsapp-status'] })
    },
  })

  const sd = useMutation({ mutationFn: () => api.get<SchedulingSession>('/api/scheduling/session') })

  const s = status.data
  const info = s ? STATUS[s.status] : null

  return (
    <div className="stack">
      <PageHeader title="WhatsApp" description="Número da clínica usado para enviar as confirmações de consulta." />

      <ErrorAlert error={status.error} />

      <Card
        title="Conexão"
        actions={
          s?.status === 'connected' && (
            <button className="btn btn-danger" onClick={() => setConfirmLogout(true)}>
              Desconectar número
            </button>
          )
        }
      >
        {status.isPending ? (
          <Spinner />
        ) : s && info ? (
          <div className="stack">
            <div className="row">
              <Badge tone={info.tone} dot>
                {info.label}
              </Badge>
              {s.status === 'connected' && <span>{formatPhone(s.phone)}</span>}
            </div>

            {s.status === 'waiting_qr' && s.qr && (
              <div className="qr-box">
                <img src={s.qr} alt="QR code para conectar o WhatsApp" />
                <div className="stack">
                  <h3>Conecte o WhatsApp da clínica</h3>
                  <ol className="qr-steps">
                    <li>Abra o WhatsApp no celular da clínica</li>
                    <li>
                      Toque em <strong>Configurações</strong> (ou ⋮) › <strong>Aparelhos conectados</strong>
                    </li>
                    <li>
                      Toque em <strong>Conectar um aparelho</strong> e aponte para este código
                    </li>
                  </ol>
                  <p className="muted small">O código muda a cada poucos segundos; esta tela atualiza sozinha.</p>
                </div>
              </div>
            )}

            {s.status === 'stopped' && (
              <Alert tone="danger">
                A conexão foi interrompida e não vai voltar sozinha. O motivo mais comum é a mesma sessão aberta em
                outro servidor. Veja os detalhes na tela de <Link to="/logs">Logs</Link>.
              </Alert>
            )}

            {s.status === 'connected' && (
              <p className="muted small">
                As confirmações e respostas dos pacientes passam por este número. Desconectar interrompe os envios até
                um novo QR code ser lido.
              </p>
            )}
          </div>
        ) : null}
      </Card>

      <Card
        title="Simples Dental"
        actions={
          <button className="btn" onClick={() => sd.mutate()} disabled={sd.isPending}>
            {sd.isPending ? <Spinner /> : 'Testar conexão'}
          </button>
        }
      >
        <div className="stack">
          <p className="muted small">
            Faz login no Simples Dental com as credenciais do serviço de agendamentos e mostra a clínica conectada.
          </p>
          <ErrorAlert error={sd.error} />
          {sd.data && (
            <Alert tone="ok">
              Conectado à clínica <strong>{sd.data.company.name}</strong> (id {sd.data.company.id}) como{' '}
              <strong>{sd.data.professional.name}</strong>.
            </Alert>
          )}
        </div>
      </Card>

      <ConfirmDialog
        open={confirmLogout}
        title="Desconectar o WhatsApp?"
        confirmLabel="Desconectar"
        danger
        busy={logout.isPending}
        onConfirm={() => logout.mutate()}
        onCancel={() => setConfirmLogout(false)}
      >
        <p>
          O número {formatPhone(s?.phone ?? null)} deixa de enviar e receber as mensagens do Consultai. Para voltar, será
          preciso ler um novo QR code com o celular da clínica.
        </p>
        {logout.error ? <ErrorAlert error={logout.error} /> : null}
      </ConfirmDialog>
    </div>
  )
}
