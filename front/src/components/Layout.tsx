import { useQuery } from '@tanstack/react-query'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { api, type ServicesHealth } from '../api'
import { useAuth } from '../auth'

/** Ícones de traço (estilo Lucide), herdam a cor do texto */
const ICONS = {
  agenda: (
    <>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18M9 16l2 2 4-4" />
    </>
  ),
  message: <path d="M21 11.5a8.4 8.4 0 0 1-12.2 7.5L3 21l2-5.6A8.4 8.4 0 1 1 21 11.5z" />,
  settings: (
    <>
      <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
    </>
  ),
  list: (
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6M8 13h8M8 17h5" />
    </>
  ),
}

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {ICONS[name]}
    </svg>
  )
}

const NAV: { to: string; label: string; icon: keyof typeof ICONS; children?: { to: string; label: string }[] }[] = [
  { to: '/agenda', label: 'Agenda', icon: 'agenda' },
  { to: '/confirmacoes', label: 'Confirmações', icon: 'calendar' },
  { to: '/whatsapp', label: 'WhatsApp', icon: 'message' },
  {
    to: '/configuracoes',
    label: 'Configurações',
    icon: 'settings',
    children: [
      { to: '/configuracoes/atendimento', label: 'Atendimento' },
      { to: '/configuracoes/profissionais', label: 'Profissionais' },
      { to: '/configuracoes/mensagens', label: 'Mensagens do WhatsApp' },
    ],
  },
  { to: '/logs', label: 'Logs', icon: 'list' },
] as const

function ServiceDot({ label, up }: { label: string; up: boolean | undefined }) {
  const color = up === undefined ? 'var(--text-muted)' : up ? 'var(--ok)' : 'var(--danger)'
  return (
    <span className="row" style={{ gap: 8 }} title={up === false ? `${label} não está respondendo` : undefined}>
      <span className="dot" style={{ color }} />
      {label}
      {up === false && <span style={{ color: 'var(--danger)' }}>· fora do ar</span>}
    </span>
  )
}

export function Layout() {
  const { user, logout } = useAuth()
  const health = useQuery({
    queryKey: ['services'],
    queryFn: () => api.get<ServicesHealth>('/api/services'),
    refetchInterval: 15_000,
  })

  const { pathname } = useLocation()

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src="/favicon.svg" alt="" />
          Consultai
        </div>
        <nav className="nav">
          {NAV.map((n) =>
            n.children ? (
              <div key={n.to} className="nav-group">
                <NavLink to={n.children[0]!.to} className={() => (pathname.startsWith(n.to) ? 'active-parent' : '')}>
                  <Icon name={n.icon} />
                  {n.label}
                </NavLink>
                <div className="nav-sub">
                  {n.children.map((c) => (
                    <NavLink key={c.to} to={c.to}>
                      {c.label}
                    </NavLink>
                  ))}
                </div>
              </div>
            ) : (
              <NavLink key={n.to} to={n.to}>
                <Icon name={n.icon} />
                {n.label}
              </NavLink>
            ),
          )}
        </nav>
        <div className="sidebar-footer">
          <div className="stack" style={{ gap: 6 }}>
            <span className="small" style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-faint)', fontWeight: 500 }}>
              Serviços
            </span>
            <ServiceDot label="WhatsApp" up={health.data?.whatsapp} />
            <ServiceDot label="Agendamentos" up={health.data?.scheduling} />
          </div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span>{user?.username}</span>
            <button className="btn-link" onClick={() => void logout()}>
              Sair
            </button>
          </div>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  )
}
