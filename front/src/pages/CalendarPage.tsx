import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type SchedulingSettings, type SettingsResponse } from '../api'
import { Alert, Badge, Card, ErrorAlert, PageHeader, Spinner } from '../components/ui'

// ---------------------------------------------------------------- tipos

interface CalendarAppointment {
  id: string
  patientName: string
  start: string
  end: string | null
  status: 'scheduled' | 'confirmed' | 'cancelled' | 'reschedule_requested' | 'unknown'
  sourceStatus: string | number | null
  room: string | null
}

interface CalendarBlock {
  id: string
  start: string
  end: string
  allDay: boolean
  description: string | null
}

interface CalendarResponse {
  appointments: CalendarAppointment[]
  blocks: CalendarBlock[]
}

type View = 'day' | 'week' | 'month'

// ---------------------------------------------------------------- datas

const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}
function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}
/** Segunda-feira da semana de `d` */
function startOfWeek(d: Date): Date {
  const day = (d.getDay() + 6) % 7
  return addDays(startOfDay(d), -day)
}
function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}
function hhmm(d: Date): string {
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}
function minutesOfDay(d: Date): number {
  return d.getHours() * 60 + d.getMinutes()
}

/** Período exibido: um dia, semana (seg–dom) ou grade do mês (6 semanas) */
function rangeOf(view: View, anchor: Date): { from: Date; to: Date; days: Date[] } {
  const first =
    view === 'day'
      ? startOfDay(anchor)
      : view === 'week'
        ? startOfWeek(anchor)
        : startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1))
  const count = view === 'day' ? 1 : view === 'week' ? 7 : 42
  const days = Array.from({ length: count }, (_, i) => addDays(first, i))
  return { from: first, to: addDays(first, count), days }
}

function titleOf(view: View, anchor: Date, days: Date[]): string {
  if (view === 'day') {
    const t = anchor.toLocaleDateString('pt-BR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    return (t.charAt(0).toUpperCase() + t.slice(1)).replace(/\./g, '')
  }
  if (view === 'month') {
    const t = anchor.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
    return t.charAt(0).toUpperCase() + t.slice(1)
  }
  const a = days[0]!
  const b = days[6]!
  const month = (d: Date) => d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')
  return a.getMonth() === b.getMonth()
    ? `${a.getDate()} – ${b.getDate()} de ${month(b)} de ${b.getFullYear()}`
    : `${a.getDate()} de ${month(a)} – ${b.getDate()} de ${month(b)} de ${b.getFullYear()}`
}

// ---------------------------------------------------------------- status

/** Status do Simples Dental: nome e cor no calendário (ordem = ordem da legenda) */
const SD_STATUS: { code: number; label: string; cls: string }[] = [
  { code: 0, label: 'Agendada', cls: 'ev-scheduled' },
  { code: 1, label: 'Confirmada', cls: 'ev-confirmed' },
  { code: 4, label: 'Paciente aguardando', cls: 'ev-waiting' },
  { code: 2, label: 'Em atendimento', cls: 'ev-inservice' },
  { code: 3, label: 'Finalizada', cls: 'ev-done' },
  { code: 7, label: 'Falta', cls: 'ev-noshow' },
  { code: 5, label: 'Cancelada pelo profissional', cls: 'ev-cancelled' },
  { code: 6, label: 'Cancelada pelo paciente', cls: 'ev-cancelled' },
]

function statusInfo(a: CalendarAppointment): { label: string; cls: string } {
  const known = SD_STATUS.find((s) => s.code === Number(a.sourceStatus))
  if (known) return known
  if (a.status === 'cancelled') return { label: 'Cancelada', cls: 'ev-cancelled' }
  return { label: `Status ${String(a.sourceStatus)}`, cls: 'ev-other' }
}

/** Itens da legenda (as canceladas têm controle próprio) */
const LEGEND = [...SD_STATUS.filter((s) => s.cls !== 'ev-cancelled'), { code: -1, label: 'Outros', cls: 'ev-other' }]

// ---------------------------------------------------------------- layout de eventos

interface Placed {
  a: CalendarAppointment
  start: Date
  end: Date
  lane: number
  lanes: number
}

/** Distribui consultas sobrepostas lado a lado */
function placeDay(list: CalendarAppointment[]): Placed[] {
  const items = list
    .map((a) => {
      const start = new Date(a.start)
      const end = a.end ? new Date(a.end) : new Date(start.getTime() + 30 * 60_000)
      return { a, start, end, lane: 0, lanes: 1 }
    })
    .sort((x, y) => x.start.getTime() - y.start.getTime() || y.end.getTime() - x.end.getTime())

  let group: Placed[] = []
  let groupEnd = 0
  const flush = () => {
    const lanes = Math.max(1, ...group.map((g) => g.lane + 1))
    for (const g of group) g.lanes = lanes
    group = []
  }
  for (const it of items) {
    if (group.length && it.start.getTime() >= groupEnd) flush()
    const laneEnds: number[] = []
    for (const g of group) laneEnds[g.lane] = Math.max(laneEnds[g.lane] ?? 0, g.end.getTime())
    let lane = 0
    while (laneEnds[lane] !== undefined && laneEnds[lane]! > it.start.getTime()) lane++
    it.lane = lane
    group.push(it)
    groupEnd = Math.max(groupEnd, it.end.getTime())
  }
  flush()
  return items
}

// ---------------------------------------------------------------- componentes

/** Faixas de atendimento "08:00-12:00,13:00-18:00" -> [[480, 720], [780, 1080]] (minutos) */
function parseWorkHours(v: string | undefined): [number, number][] {
  const toMin = (t: string) => {
    const [h, m] = t.split(':').map(Number)
    return (h ?? 0) * 60 + (m ?? 0)
  }
  return (v ?? '')
    .split(',')
    .map((r) => r.trim().split('-'))
    .filter((r) => r.length === 2)
    .map(([a, b]) => [toMin(a!), toMin(b!)] as [number, number])
    .filter(([a, b]) => b > a)
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

interface Grid {
  /** Primeiro e último minuto do dia exibidos */
  startMin: number
  endMin: number
  /** Intervalo entre as linhas, em minutos */
  step: number
  /** Altura de cada linha, em px */
  rowPx: number
}

/** Altura da linha por intervalo: linhas curtas não ficam espremidas */
const ROW_PX: Record<number, number> = { 5: 18, 10: 20, 15: 24, 20: 28, 30: 34, 60: 56 }

/**
 * Grade da semana conforme os horários marcados:
 *  - vai do início da primeira consulta ao fim da última (sem consultas: horário de atendimento);
 *  - as linhas seguem o intervalo das consultas (ex.: 08:30, 09:15 -> a cada 15 min),
 *    para cada consulta começar exatamente numa linha.
 */
function buildGrid(appointments: CalendarAppointment[], work: [number, number][], fallbackStep: number): Grid {
  const marks: number[] = []
  let lo = Infinity
  let hi = -Infinity
  for (const a of appointments) {
    const s = new Date(a.start)
    const e = a.end ? new Date(a.end) : new Date(s.getTime() + 30 * 60_000)
    const sm = minutesOfDay(s)
    const em = sameDay(s, e) ? minutesOfDay(e) : 24 * 60
    marks.push(sm, em)
    lo = Math.min(lo, sm)
    hi = Math.max(hi, em)
  }
  if (!Number.isFinite(lo)) {
    // sem consultas na semana: horário de atendimento (ou 08–18)
    lo = work.length ? Math.min(...work.map((w) => w[0])) : 8 * 60
    hi = work.length ? Math.max(...work.map((w) => w[1])) : 18 * 60
  }

  // intervalo = maior divisor comum dos horários (no máximo 60 min, no mínimo 5)
  let step = marks.length ? marks.reduce((g, m) => gcd(g, m % 60), 60) : fallbackStep
  if (!step || step > 60) step = 60
  step = Math.max(5, step)
  if (60 % step !== 0) step = 60 / Math.ceil(60 / step)

  const startMin = Math.floor(lo / step) * step
  const endMin = Math.min(24 * 60, Math.max(startMin + step, Math.ceil(hi / step) * step))
  const rowPx = ROW_PX[step] ?? Math.max(18, Math.round((step / 60) * 56))
  return { startMin, endMin, step, rowPx }
}

function WeekView({
  days,
  appointments,
  blocks,
  onSelect,
  today,
  workHours,
  slotStep,
}: {
  days: Date[]
  appointments: CalendarAppointment[]
  blocks: CalendarBlock[]
  onSelect: (a: CalendarAppointment) => void
  today: Date
  workHours: [number, number][]
  slotStep: number
}) {
  const grid = useMemo(() => buildGrid(appointments, workHours, slotStep), [appointments, workHours, slotStep])
  const pxPerMin = grid.rowPx / grid.step
  const rows = Array.from(
    { length: (grid.endMin - grid.startMin) / grid.step },
    (_, i) => grid.startMin + i * grid.step,
  )
  const top = (d: Date) => (minutesOfDay(d) - grid.startMin) * pxPerMin
  const height = rows.length * grid.rowPx
  const inWork = (m: number) => workHours.length === 0 || workHours.some(([a, b]) => m >= a && m < b)
  const label = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

  return (
    <div className={`cal-week${days.length === 1 ? ' single' : ''}`}>
      <div className="cal-week-head">
        <div />
        {days.map((d, i) => {
          const dayBlocks = blocks.filter((b) => b.allDay && overlapsDay(b, d))
          return (
            <div key={i} className={`cal-day-head${sameDay(d, today) ? ' today' : ''}`}>
              <span className="cal-wd">{WEEKDAYS[(d.getDay() + 6) % 7]}</span>
              <span className="cal-dn">{d.getDate()}</span>
              {dayBlocks.map((b) => (
                <span key={b.id} className="cal-allday" title={b.description ?? 'Bloqueado'}>
                  {b.description ?? 'Bloqueado'}
                </span>
              ))}
            </div>
          )
        })}
      </div>

      <div className="cal-week-body" style={{ height }}>
        <div className="cal-hours">
          {rows.map((m) => (
            <div key={m} style={{ height: grid.rowPx }} className={m % 60 === 0 ? 'full' : undefined}>
              {label(m)}
            </div>
          ))}
        </div>
        {days.map((d, i) => {
          const dayAppts = appointments.filter((a) => sameDay(new Date(a.start), d))
          const dayBlocks = blocks.filter((b) => !b.allDay && overlapsDay(b, d))
          const isToday = sameDay(d, today)
          return (
            <div
              key={i}
              className={`cal-col${isToday ? ' today' : ''}${d.getDay() === 0 || d.getDay() === 6 ? ' weekend' : ''}`}
            >
              {rows.map((m) => (
                <div
                  key={m}
                  className={`cal-slot${(m + grid.step) % 60 === 0 ? ' hour-end' : ''}${inWork(m) ? '' : ' off'}`}
                  style={{ height: grid.rowPx }}
                />
              ))}

              {dayBlocks.map((b) => {
                const s = new Date(Math.max(new Date(b.start).getTime(), d.getTime()))
                const e = new Date(Math.min(new Date(b.end).getTime(), addDays(d, 1).getTime() - 60_000))
                const t = Math.max(0, top(s))
                const bottom = Math.min(height, top(e))
                if (bottom <= t) return null
                return (
                  <div
                    key={b.id}
                    className="cal-block"
                    style={{ top: t, height: bottom - t }}
                    title={`${b.description ?? 'Bloqueado'} · ${hhmm(new Date(b.start))}–${hhmm(new Date(b.end))}`}
                  >
                    <span>{b.description ?? 'Bloqueado'}</span>
                  </div>
                )
              })}

              {placeDay(dayAppts).map((p) => {
                const info = statusInfo(p.a)
                const h = Math.max(20, top(p.end) - top(p.start) - 2)
                return (
                  <button
                    key={p.a.id}
                    type="button"
                    className={`cal-event ${info.cls}`}
                    style={{
                      top: top(p.start) + 1,
                      height: h,
                      left: `calc(${(p.lane / p.lanes) * 100}% + 2px)`,
                      width: `calc(${100 / p.lanes}% - 4px)`,
                    }}
                    onClick={() => onSelect(p.a)}
                    title={`${hhmm(p.start)} ${p.a.patientName} · ${info.label}`}
                  >
                    <span className="cal-ev-time">{hhmm(p.start)}</span>
                    <span className="cal-ev-name">{p.a.patientName}</span>
                  </button>
                )
              })}

              {isToday && minutesOfDay(today) >= grid.startMin && minutesOfDay(today) <= grid.endMin && (
                <div className="cal-now" style={{ top: top(today) }} />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function overlapsDay(b: CalendarBlock, d: Date): boolean {
  return new Date(b.start).getTime() < addDays(d, 1).getTime() && new Date(b.end).getTime() > d.getTime()
}

function MonthView({
  days,
  month,
  appointments,
  blocks,
  onSelect,
  onOpenDay,
  today,
}: {
  days: Date[]
  month: number
  appointments: CalendarAppointment[]
  blocks: CalendarBlock[]
  onSelect: (a: CalendarAppointment) => void
  onOpenDay: (d: Date) => void
  today: Date
}) {
  return (
    <div className="cal-month">
      {WEEKDAYS.map((w) => (
        <div key={w} className="cal-month-wd">
          {w}
        </div>
      ))}
      {days.map((d, i) => {
        const list = appointments
          .filter((a) => sameDay(new Date(a.start), d))
          .sort((x, y) => x.start.localeCompare(y.start))
        const blocked = blocks.find((b) => overlapsDay(b, d))
        const shown = list.slice(0, 3)
        return (
          <div
            key={i}
            className={`cal-cell${d.getMonth() !== month ? ' other' : ''}${sameDay(d, today) ? ' today' : ''}`}
          >
            <button type="button" className="cal-cell-day" onClick={() => onOpenDay(d)} title="Ver o dia">
              {d.getDate()}
            </button>
            {blocked && list.length === 0 && (
              <span className="cal-cell-block" title={blocked.description ?? 'Bloqueado'}>
                {blocked.description ?? 'Bloqueado'}
              </span>
            )}
            {shown.map((a) => (
              <button key={a.id} type="button" className={`cal-pill ${statusInfo(a).cls}`} onClick={() => onSelect(a)}>
                {hhmm(new Date(a.start))} {a.patientName}
              </button>
            ))}
            {list.length > shown.length && (
              <button type="button" className="cal-more" onClick={() => onOpenDay(d)}>
                +{list.length - shown.length} mais
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

function AppointmentDialog({ a, onClose }: { a: CalendarAppointment | null; onClose: () => void }) {
  useEffect(() => {
    if (!a) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [a, onClose])
  if (!a) return null
  const start = new Date(a.start)
  const info = statusInfo(a)
  const when = start.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })
  return (
    <div className="cal-overlay" onClick={onClose}>
      <div className="card cal-dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Consulta">
        <div className="stack" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{a.patientName || 'Paciente'}</h2>
            <span className={`badge cal-badge ${info.cls}`}>{info.label}</span>
          </div>
          <p>
            {when.charAt(0).toUpperCase() + when.slice(1)}
            <br />
            <strong>
              {hhmm(start)}
              {a.end && ` – ${hhmm(new Date(a.end))}`}
            </strong>
          </p>
          {a.room && <p className="muted small">Cadeira: {a.room}</p>}
          <p className="muted small">Consulta nº {a.id} no Simples Dental</p>
          <div>
            <button className="btn" onClick={onClose}>
              Fechar
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- página

export function CalendarPage() {
  const settings = useQuery({
    queryKey: ['settings', 'scheduling'],
    queryFn: () => api.get<SettingsResponse<SchedulingSettings>>('/api/settings/scheduling'),
  })
  const professionals = useMemo(
    () =>
      [...(settings.data?.settings.professionals ?? [])].sort((a, b) =>
        a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }),
      ),
    [settings.data],
  )

  const workHours = useMemo(() => parseWorkHours(settings.data?.settings.workHours), [settings.data])

  // padrão: a primeira profissional em ordem alfabética
  const [picked, setPicked] = useState<number | null>(null)
  const professionalId = picked ?? professionals[0]?.id ?? null

  // celular: começa na visão do dia (a semana não cabe na tela)
  const [view, setView] = useState<View>(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches ? 'day' : 'week',
  )
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()))
  const [showCancelled, setShowCancelled] = useState(false)
  const [selected, setSelected] = useState<CalendarAppointment | null>(null)
  // hora atual, atualizada a cada minuto (linha do "agora" e destaque de hoje)
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(t)
  }, [])

  const { from, to, days } = rangeOf(view, anchor)

  const calendar = useQuery({
    queryKey: ['calendar', professionalId, from.toISOString(), to.toISOString()],
    queryFn: () =>
      api.get<CalendarResponse>(
        `/api/calendar?${new URLSearchParams({
          from: from.toISOString(),
          to: to.toISOString(),
          professionalId: String(professionalId),
        })}`,
      ),
    enabled: professionalId !== null,
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  })

  const appointments = useMemo(
    () => (calendar.data?.appointments ?? []).filter((a) => showCancelled || a.status !== 'cancelled'),
    [calendar.data, showCancelled],
  )
  const blocks = calendar.data?.blocks ?? []

  /** Quantidade por cor da legenda */
  const counts = useMemo(() => {
    const byCls: Record<string, number> = {}
    for (const a of calendar.data?.appointments ?? []) {
      const cls = statusInfo(a).cls
      byCls[cls] = (byCls[cls] ?? 0) + 1
    }
    return byCls
  }, [calendar.data])

  function move(step: number) {
    setAnchor((d) =>
      view === 'day'
        ? addDays(d, step)
        : view === 'week'
          ? addDays(d, step * 7)
          : new Date(d.getFullYear(), d.getMonth() + step, 1),
    )
  }

  return (
    <div className="stack">
      <PageHeader title="Agenda" description="Consultas e bloqueios da agenda no Simples Dental." />

      {settings.error && <ErrorAlert error={settings.error} />}
      {settings.data && professionals.length === 0 && (
        <Alert tone="info">
          Nenhuma profissional cadastrada. Cadastre em{' '}
          <Link to="/configuracoes/profissionais">Configurações → Profissionais</Link>.
        </Alert>
      )}

      <Card>
        <div className="stack" style={{ gap: 14 }}>
          <div className="row cal-toolbar" style={{ justifyContent: 'space-between' }}>
            <div className="row cal-prof">
              <label className="row" style={{ gap: 8 }}>
                <span className="small muted">Profissional</span>
                <select
                  className="input input-sm"
                  style={{ minWidth: 200 }}
                  value={professionalId ?? ''}
                  onChange={(e) => setPicked(Number(e.target.value))}
                  disabled={professionals.length === 0}
                >
                  {professionals.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {!p.active && ' (desativada)'}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row">
              <div className="tabs" style={{ marginBottom: 0 }} role="tablist">
                <button className={view === 'day' ? 'active' : ''} onClick={() => setView('day')}>
                  Dia
                </button>
                <button className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>
                  Semana
                </button>
                <button className={view === 'month' ? 'active' : ''} onClick={() => setView('month')}>
                  Mês
                </button>
              </div>
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="row">
              <button className="btn btn-sm" onClick={() => move(-1)} aria-label="Anterior">
                ‹
              </button>
              <button className="btn btn-sm" onClick={() => setAnchor(startOfDay(now))}>
                Hoje
              </button>
              <button className="btn btn-sm" onClick={() => move(1)} aria-label="Próximo">
                ›
              </button>
              <h2 style={{ marginLeft: 6 }}>{titleOf(view, anchor, days)}</h2>
              {calendar.isFetching && <Spinner />}
            </div>
            <div className="row cal-legend">
              {LEGEND.filter((l) => l.code <= 1 || (counts[l.cls] ?? 0) > 0).map((l) => (
                <span key={l.cls}>
                  <i className={l.cls} /> {l.label} ({counts[l.cls] ?? 0})
                </span>
              ))}
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
                Canceladas ({counts['ev-cancelled'] ?? 0})
              </label>
            </div>
          </div>

          <ErrorAlert error={calendar.error} />

          {view === 'week' ? (
            <WeekView
              days={days}
              appointments={appointments}
              blocks={blocks}
              onSelect={setSelected}
              today={now}
              workHours={workHours}
              slotStep={
                professionals.find((p) => p.id === professionalId)?.rescheduling?.slotStepMinutes ??
                settings.data?.settings.slotStepMinutes ??
                30
              }
            />
          ) : (
            <MonthView
              days={days}
              month={anchor.getMonth()}
              appointments={appointments}
              blocks={blocks}
              onSelect={setSelected}
              today={now}
              onOpenDay={(d) => {
                setAnchor(d)
                setView('day')
              }}
            />
          )}
          {calendar.data && <Badge>{appointments.length} consulta(s) no período</Badge>}
        </div>
      </Card>

      <AppointmentDialog a={selected} onClose={() => setSelected(null)} />
    </div>
  )
}
