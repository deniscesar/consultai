import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import {
  ApiError,
  api,
  type Professional,
  type SchedulingSettings,
  type SettingsResponse,
  type WhatsAppSettings,
} from '../api'
import { Alert, Card, ErrorAlert, Field, PageHeader, Spinner, errorMessage } from '../components/ui'

/** Configurações → Atendimento */
export function ClinicHoursSettingsPage() {
  return (
    <div>
      <PageHeader
        title="Atendimento"
        description="Horário de atendimento e feriados da clínica. As alterações valem imediatamente."
      />
      <SchedulingSettingsForm section="atendimento" />
    </div>
  )
}

/** Configurações → Profissionais */
export function SchedulingSettingsPage() {
  return (
    <div>
      <PageHeader
        title="Profissionais"
        description="Profissionais, envio automático das confirmações e opções de remarcação. As alterações valem imediatamente."
      />
      <SchedulingSettingsForm section="remarcacoes" />
    </div>
  )
}

/** Configurações → Mensagens do WhatsApp */
export function MessagesSettingsPage() {
  return (
    <div>
      <PageHeader
        title="Mensagens do WhatsApp"
        description="Textos enviados aos pacientes, nome da clínica e intervalo entre envios. As alterações valem imediatamente."
      />
      <MessagesSettingsForm />
    </div>
  )
}

// ---------------------------------------------------------------- utilidades

function useSettings<T>(service: 'scheduling' | 'whatsapp') {
  const queryClient = useQueryClient()
  const key = ['settings', service]
  const query = useQuery({
    queryKey: key,
    queryFn: () => api.get<SettingsResponse<T>>(`/api/settings/${service}`),
  })
  const save = useMutation({
    mutationFn: (settings: T) => api.put<{ settings: T }>(`/api/settings/${service}`, settings),
    onSuccess: (res) =>
      queryClient.setQueryData<SettingsResponse<T>>(key, (old) => (old ? { ...old, settings: res.settings } : old)),
  })
  return { query, save }
}

function SaveBar({
  dirty,
  blocked,
  saving,
  saved,
  error,
  onSave,
  onReset,
  onDefaults,
}: {
  dirty: boolean
  /** Há um problema no formulário que impede salvar */
  blocked?: boolean
  saving: boolean
  saved: boolean
  error: unknown
  onSave: () => void
  onReset: () => void
  onDefaults: () => void
}) {
  const details = error instanceof ApiError && error.details
  return (
    <div className="stack">
      {error ? (
        <Alert tone="danger">{details ? 'Corrija os campos destacados antes de salvar.' : errorMessage(error)}</Alert>
      ) : null}
      <div className="save-bar">
        <div className="small muted">
          {saved && !dirty ? '✓ Configurações salvas' : dirty ? 'Há alterações não salvas' : 'Nenhuma alteração'}
        </div>
        <div className="row">
          <button className="btn-link" onClick={onDefaults} type="button">
            Restaurar padrões
          </button>
          <button className="btn" onClick={onReset} disabled={!dirty || saving} type="button">
            Descartar
          </button>
          <button className="btn btn-primary" onClick={onSave} disabled={!dirty || saving || blocked} type="button">
            {saving ? <Spinner /> : 'Salvar'}
          </button>
        </div>
      </div>
    </div>
  )
}

function fieldError(error: unknown, path: string): string | undefined {
  if (!(error instanceof ApiError) || !error.details) return undefined
  return error.details[path]?.[0]
}

// ---------------------------------------------------------------- atendimento

interface Range {
  from: string
  to: string
}

function parseRanges(value: string): Range[] {
  return value
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [from = '', to = ''] = r.split('-')
      return { from, to }
    })
}

function rangesProblem(ranges: Range[]): string | null {
  if (ranges.length === 0) return 'Informe ao menos uma faixa de horário.'
  const sorted = [...ranges].sort((a, b) => a.from.localeCompare(b.from))
  for (const [i, r] of sorted.entries()) {
    if (!r.from || !r.to) return 'Preencha início e fim de todas as faixas.'
    if (r.from >= r.to) return `A faixa ${r.from}–${r.to} termina antes de começar.`
    const next = sorted[i + 1]
    if (next && next.from < r.to) return `As faixas ${r.from}–${r.to} e ${next.from}–${next.to} se sobrepõem.`
  }
  return null
}

function formatHoliday(h: string): string {
  const parts = h.split('-')
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : `${parts[1]}/${parts[0]} (todo ano)`
}

function professionalsProblem(list: Professional[]): string | null {
  if (list.some((p) => !p.name.trim())) return 'Informe o nome de todas as profissionais.'
  if (list.some((p) => !Number.isInteger(p.id) || p.id <= 0))
    return 'Informe um ID válido (número) para todas as profissionais.'
  if (new Set(list.map((p) => p.id)).size !== list.length) return 'Há profissionais com o mesmo ID.'
  return null
}

function ProfessionalsCard({
  list,
  onChange,
  serverError,
}: {
  list: Professional[]
  onChange: (list: Professional[]) => void
  serverError?: string
}) {
  const problem = professionalsProblem(list)
  const update = (i: number, patch: Partial<Professional>) =>
    onChange(list.map((p, j) => (j === i ? { ...p, ...patch } : p)))
  const activeCount = list.filter((p) => p.active).length

  return (
    <Card title="Profissionais">
      <div className="stack">
        <p className="muted small">
          Agendas lidas no Simples Dental. O ID é o número da profissional no Simples Dental. O{' '}
          <strong>envio automático</strong> manda, de segunda a sexta no horário escolhido, as confirmações das
          consultas do próximo dia útil (na sexta, as de segunda) — só para profissionais ativas.
        </p>
        {list.length > 0 && (
          <div className="table-scroll">
            <table className="logs-table">
              <thead>
                <tr>
                  <th style={{ width: 80 }}>Ativa</th>
                  <th>Nome</th>
                  <th style={{ width: 130 }}>ID</th>
                  <th style={{ width: 230 }}>Envio automático</th>
                  <th style={{ width: 100 }} />
                </tr>
              </thead>
              <tbody>
                {list.map((p, i) => (
                  <tr key={i}>
                    <td>
                      <input
                        type="checkbox"
                        checked={p.active}
                        aria-label={`Ativar ${p.name}`}
                        onChange={(e) => update(i, { active: e.target.checked })}
                      />
                    </td>
                    <td>
                      <input
                        className="input input-sm"
                        style={{ width: '100%' }}
                        value={p.name}
                        placeholder="Nome"
                        onChange={(e) => update(i, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className="input input-sm"
                        style={{ width: '100%' }}
                        inputMode="numeric"
                        value={p.id || ''}
                        placeholder="Ex.: 123456"
                        onChange={(e) =>
                          update(i, {
                            id: Number(e.target.value.replace(/\D/g, '')) || 0,
                          })
                        }
                      />
                    </td>
                    <td>
                      <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
                        <label className="row small" style={{ gap: 6, flexWrap: 'nowrap' }}>
                          <input
                            type="checkbox"
                            checked={p.autoConfirmation.enabled}
                            disabled={!p.active}
                            aria-label={`Envio automático de ${p.name}`}
                            onChange={(e) =>
                              update(i, {
                                autoConfirmation: {
                                  ...p.autoConfirmation,
                                  enabled: e.target.checked,
                                },
                              })
                            }
                          />
                          {p.autoConfirmation.enabled && p.active ? 'Ligado às' : 'Desligado'}
                        </label>
                        <input
                          type="time"
                          className="input input-sm"
                          style={{ width: 110 }}
                          value={p.autoConfirmation.time}
                          disabled={!p.active || !p.autoConfirmation.enabled}
                          aria-label={`Horário do envio de ${p.name}`}
                          onChange={(e) =>
                            update(i, {
                              autoConfirmation: {
                                ...p.autoConfirmation,
                                time: e.target.value,
                              },
                            })
                          }
                        />
                      </div>
                    </td>
                    <td>
                      <button
                        className="btn btn-sm"
                        type="button"
                        onClick={() => onChange(list.filter((_, j) => j !== i))}
                      >
                        Remover
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div>
          <button
            className="btn btn-sm"
            type="button"
            onClick={() =>
              onChange([
                ...list,
                {
                  id: 0,
                  name: '',
                  active: true,
                  autoConfirmation: { enabled: false, time: '08:00' },
                },
              ])
            }
          >
            + Adicionar profissional
          </button>
        </div>
        {list.length === 0 && (
          <Alert tone="info">
            Nenhuma cadastrada: é usada a agenda da profissional do usuário que faz login no Simples Dental.
          </Alert>
        )}
        {list.length > 0 && activeCount === 0 && (
          <Alert tone="warn">Nenhuma profissional ativa: nenhuma confirmação será enviada.</Alert>
        )}
        {(problem || serverError) && <Alert tone="danger">{problem ?? serverError}</Alert>}
      </div>
    </Card>
  )
}

/** Campos de cada tela: "Restaurar padrões" só mexe nos campos da tela aberta */
const SECTION_FIELDS = {
  atendimento: ['workHours', 'extraHolidays'],
  remarcacoes: ['slotStepMinutes', 'searchDays'],
} as const satisfies Record<string, readonly (keyof SchedulingSettings)[]>

type SchedulingSection = keyof typeof SECTION_FIELDS

function SchedulingSettingsForm({ section }: { section: SchedulingSection }) {
  const { query, save } = useSettings<SchedulingSettings>('scheduling')
  // null = sem edição: mostra o que está salvo
  const [draft, setForm] = useState<SchedulingSettings | null>(null)
  const [newDate, setNewDate] = useState('')
  const [yearly, setYearly] = useState(false)
  const form = draft ?? query.data?.settings ?? null

  const ranges = useMemo(() => (form ? parseRanges(form.workHours) : []), [form])
  const problem = rangesProblem(ranges)

  if (query.error) return <ErrorAlert error={query.error} />
  if (!form || !query.data) return <Spinner />

  const dirty = JSON.stringify(form) !== JSON.stringify(query.data.settings)
  const setRanges = (rs: Range[]) =>
    setForm({
      ...form,
      workHours: rs.map((r) => `${r.from}-${r.to}`).join(','),
    })

  function addHoliday() {
    if (!form || !newDate) return
    const value = yearly ? newDate.slice(5) : newDate
    if (!form.extraHolidays.includes(value)) {
      setForm({
        ...form,
        extraHolidays: [...form.extraHolidays, value].sort(),
      })
    }
    setNewDate('')
  }

  return (
    <div className="stack">
      {section === 'atendimento' ? (
        <div className="grid-2">
          <Card title="Horário de atendimento">
            <div className="stack">
              <p className="muted small">
                De segunda a sexta. Os horários oferecidos para remarcar ficam dentro destas faixas, sem conflitar com
                consultas e compromissos da agenda.
              </p>
              <div className="ranges">
                {ranges.map((r, i) => (
                  <div className="row" key={i}>
                    <input
                      type="time"
                      className="input input-sm"
                      value={r.from}
                      aria-label="Início"
                      onChange={(e) => setRanges(ranges.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))}
                    />
                    <span className="muted">até</span>
                    <input
                      type="time"
                      className="input input-sm"
                      value={r.to}
                      aria-label="Fim"
                      onChange={(e) => setRanges(ranges.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))}
                    />
                    {ranges.length > 1 && (
                      <button
                        className="btn btn-sm"
                        type="button"
                        onClick={() => setRanges(ranges.filter((_, j) => j !== i))}
                      >
                        Remover
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div>
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() => setRanges([...ranges, { from: '13:00', to: '18:00' }])}
                >
                  + Adicionar faixa
                </button>
              </div>
              {(problem || fieldError(save.error, 'workHours')) && (
                <Alert tone="danger">{problem ?? fieldError(save.error, 'workHours')}</Alert>
              )}
            </div>
          </Card>

          <Card title="Feriados e recessos">
            <div className="stack">
              <p className="muted small">
                Feriados nacionais, Carnaval, Sexta-feira Santa e Corpus Christi já são considerados. Adicione aqui os
                feriados municipais e os dias em que a clínica não atende.
              </p>
              <div className="row">
                <input
                  type="date"
                  className="input input-sm"
                  value={newDate}
                  onChange={(e) => setNewDate(e.target.value)}
                  aria-label="Data do feriado"
                />
                <label className="row small" style={{ gap: 6 }}>
                  <input type="checkbox" checked={yearly} onChange={(e) => setYearly(e.target.checked)} />
                  Repete todo ano
                </label>
                <button className="btn btn-sm" type="button" onClick={addHoliday} disabled={!newDate}>
                  Adicionar
                </button>
              </div>
              {form.extraHolidays.length > 0 ? (
                <div className="chips">
                  {form.extraHolidays.map((h) => (
                    <span className="chip" key={h}>
                      {formatHoliday(h)}
                      <button
                        type="button"
                        aria-label={`Remover ${formatHoliday(h)}`}
                        onClick={() =>
                          setForm({
                            ...form,
                            extraHolidays: form.extraHolidays.filter((x) => x !== h),
                          })
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="small muted">Nenhum feriado extra cadastrado.</p>
              )}
              {fieldError(save.error, 'extraHolidays') && (
                <Alert tone="danger">{fieldError(save.error, 'extraHolidays')}</Alert>
              )}
            </div>
          </Card>
        </div>
      ) : (
        <>
          <ProfessionalsCard
            list={form.professionals}
            onChange={(professionals) => setForm({ ...form, professionals })}
            serverError={fieldError(save.error, 'professionals')}
          />
          <Card title="Opções de remarcação">
            <div className="stack">
              <Field
                label="Intervalo entre horários"
                htmlFor="step"
                hint="De quanto em quanto tempo os horários podem começar (ex.: 08:00, 08:30, 09:00…)."
                error={fieldError(save.error, 'slotStepMinutes')}
              >
                <select
                  id="step"
                  className="input"
                  value={form.slotStepMinutes}
                  onChange={(e) => setForm({ ...form, slotStepMinutes: Number(e.target.value) })}
                >
                  {[10, 15, 20, 30, 45, 60].map((m) => (
                    <option key={m} value={m}>
                      {m} minutos
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="Procurar horários nos próximos"
                htmlFor="days"
                hint="Quantos dias à frente o sistema procura horários livres."
                error={fieldError(save.error, 'searchDays')}
              >
                <div className="row">
                  <input
                    id="days"
                    type="number"
                    min={1}
                    max={120}
                    className="input input-sm"
                    style={{ width: 90 }}
                    value={form.searchDays}
                    onChange={(e) => setForm({ ...form, searchDays: Number(e.target.value) })}
                  />
                  <span className="muted">dias</span>
                </div>
              </Field>
            </div>
          </Card>
        </>
      )}

      <SaveBar
        dirty={dirty}
        blocked={section === 'atendimento' ? !!problem : !!professionalsProblem(form.professionals)}
        saving={save.isPending}
        saved={save.isSuccess}
        error={save.error}
        onSave={() => save.mutate(form)}
        onReset={() => {
          save.reset()
          setForm(null)
        }}
        onDefaults={() => {
          const defaults = query.data.defaults
          const next = { ...form }
          for (const k of SECTION_FIELDS[section]) Object.assign(next, { [k]: defaults[k] })
          setForm(next)
        }}
      />
    </div>
  )
}

// ---------------------------------------------------------------- mensagens

type MessageKey = keyof WhatsAppSettings['messages']

const MESSAGE_FIELDS: {
  key: MessageKey
  label: string
  hint: string
  rows?: number
}[] = [
  {
    key: 'confirmation',
    label: 'Pedido de confirmação',
    hint: 'Enviado com os botões Confirmar, Reagendar e Cancelar. Variáveis: {nome}, {profissional}, {clinica}, {data}.',
    rows: 8,
  },
  {
    key: 'confirmed',
    label: 'Após confirmar',
    hint: 'Resposta quando o paciente confirma.',
  },
  {
    key: 'cancelled',
    label: 'Após cancelar',
    hint: 'Resposta quando o paciente cancela.',
  },
  {
    key: 'rescheduleOptions',
    label: 'Opções de horário',
    hint: 'Texto acima dos botões com os horários livres.',
  },
  {
    key: 'rescheduled',
    label: 'Consulta remarcada',
    hint: 'Resposta após escolher o novo horário. Variável: {data}.',
  },
  {
    key: 'noSlots',
    label: 'Sem horários livres',
    hint: 'Quando não há horários disponíveis no período de busca.',
  },
  {
    key: 'slotTaken',
    label: 'Horário ocupado',
    hint: 'Quando o horário escolhido foi ocupado nesse meio tempo.',
  },
  {
    key: 'appointmentCancelled',
    label: 'Consulta já cancelada',
    hint: 'Quando o paciente tenta remarcar uma consulta que já foi cancelada.',
  },
  {
    key: 'failure',
    label: 'Falha no sistema',
    hint: 'Quando o Simples Dental não responde e a resposta não é registrada.',
  },
  {
    key: 'rescheduleManual',
    label: 'Remarcação manual',
    hint: 'Usada só quando o serviço de agendamentos não está configurado.',
  },
]

/** Mesma regra do whatsapp-service: " com *{x}*" some quando a variável está vazia */
function renderTemplate(template: string, vars: Record<string, string | undefined>): string {
  return template
    .replace(/\s+(com|na|no|em)\s+\*\{(\w+)\}\*/g, (m, _w, name: string) => (vars[name] ? m : ''))
    .replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? (vars[name] ?? '') : m))
}

/** Renderiza o negrito do WhatsApp (*texto*) na prévia */
function WhatsAppText({ text }: { text: string }) {
  const parts = text.split(/(\*[^*\n]+\*)/g)
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('*') && p.endsWith('*') && p.length > 2 ? <strong key={i}>{p.slice(1, -1)}</strong> : p,
      )}
    </>
  )
}

function sampleDate(): string {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1)
  d.setHours(14, 30, 0, 0)
  const weekday = d.toLocaleDateString('pt-BR', { weekday: 'long' })
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${d.toLocaleDateString('pt-BR')} às 14:30`
}

/** Horários de exemplo para os botões da prévia ("Ter 05/01 às 09:00") */
function sampleSlots(): string[] {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1)
  const wd = d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
  const day = `${wd.charAt(0).toUpperCase()}${wd.slice(1)} ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`
  return ['09:00', '10:30', '15:00'].map((h) => `${day} às ${h}`)
}

/** Prévia da mensagem como o paciente recebe (botões e rodapé conforme o tipo) */
function MessagePreview({
  messageKey,
  text,
  clinicName,
}: {
  messageKey: MessageKey
  text: string
  clinicName: string
}) {
  const vars = { nome: 'Maria', profissional: 'Dra. Ana Souza', clinica: clinicName, data: sampleDate() }
  const body = renderTemplate(text, vars)
  const extra: { footer?: string; buttons?: string[] } =
    messageKey === 'confirmation'
      ? { footer: clinicName, buttons: ['✅ Confirmar', '🔄 Reagendar', '❌ Cancelar'] }
      : messageKey === 'rescheduleOptions'
        ? { footer: 'Nenhum serve? Responda OUTROS', buttons: sampleSlots() }
        : {}
  return (
    <div className="wa-preview">
      <div className="wa-bubble">
        {body.trim() ? <WhatsAppText text={body} /> : <span className="muted">(mensagem vazia)</span>}
        {extra.footer && <div className="wa-footer">{extra.footer}</div>}
      </div>
      {extra.buttons && (
        <div className="wa-buttons">
          {extra.buttons.map((b) => (
            <span key={b}>{b}</span>
          ))}
        </div>
      )}
    </div>
  )
}

function MessagesSettingsForm() {
  const { query, save } = useSettings<WhatsAppSettings>('whatsapp')
  // null = sem edição: mostra o que está salvo
  const [draft, setForm] = useState<WhatsAppSettings | null>(null)
  const form = draft ?? query.data?.settings ?? null

  if (query.error) return <ErrorAlert error={query.error} />
  if (!form || !query.data) return <Spinner />

  const defaults = query.data.defaults
  const dirty = JSON.stringify(form) !== JSON.stringify(query.data.settings)
  const setMessage = (key: MessageKey, value: string) =>
    setForm({ ...form, messages: { ...form.messages, [key]: value } })

  return (
    <div className="stack">
      <Card title="Geral">
        <div className="stack">
          <Field
            label="Nome da clínica"
            htmlFor="clinic"
            hint="Aparece no rodapé das mensagens e na variável {clinica}."
            error={fieldError(save.error, 'clinicName')}
          >
            <input
              id="clinic"
              className="input"
              value={form.clinicName}
              maxLength={60}
              onChange={(e) => setForm({ ...form, clinicName: e.target.value })}
            />
          </Field>
          <Field
            label="Intervalo entre envios"
            htmlFor="interval"
            hint="Tempo entre um pedido de confirmação e outro (mínimo 60s), para reduzir o risco de bloqueio do número. As respostas aos pacientes não esperam."
            error={fieldError(save.error, 'sendIntervalSeconds')}
          >
            <div className="row">
              <input
                id="interval"
                type="number"
                min={60}
                max={600}
                step={10}
                className="input input-sm"
                style={{ width: 90 }}
                value={form.sendIntervalSeconds}
                onChange={(e) =>
                  setForm({
                    ...form,
                    sendIntervalSeconds: Number(e.target.value),
                  })
                }
              />
              <span className="muted">segundos</span>
            </div>
          </Field>
        </div>
      </Card>

      <Card title="Textos">
        <p className="muted small" style={{ marginTop: -4 }}>
          À esquerda, como o paciente vê a mensagem (dados fictícios); à direita, o texto. Use *texto* para negrito.
        </p>
        <div className="msg-list">
          {MESSAGE_FIELDS.map((f) => (
            <div key={f.key} className="msg-row">
              <div className="msg-preview">
                <MessagePreview messageKey={f.key} text={form.messages[f.key]} clinicName={form.clinicName} />
              </div>
              <div className="msg-edit">
                <Field
                  htmlFor={`msg-${f.key}`}
                  label={
                    <span className="row" style={{ justifyContent: 'space-between' }}>
                      {f.label}
                      {form.messages[f.key] !== defaults.messages[f.key] && (
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => setMessage(f.key, defaults.messages[f.key])}
                        >
                          Restaurar texto padrão
                        </button>
                      )}
                    </span>
                  }
                  hint={f.hint}
                  error={fieldError(save.error, 'messages')}
                >
                  <textarea
                    id={`msg-${f.key}`}
                    className="input"
                    rows={f.rows ?? 4}
                    value={form.messages[f.key]}
                    onChange={(e) => setMessage(f.key, e.target.value)}
                  />
                </Field>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        saved={save.isSuccess}
        error={save.error}
        onSave={() => save.mutate(form)}
        onReset={() => {
          save.reset()
          setForm(null)
        }}
        onDefaults={() => setForm(defaults)}
      />
    </div>
  )
}
