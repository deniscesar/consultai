import { Navigate, Route, Routes, useSearchParams } from 'react-router-dom'
import { useAuth } from './auth'
import { Layout } from './components/Layout'
import { Spinner } from './components/ui'
import { BillingPage } from './pages/BillingPage'
import { CalendarPage } from './pages/CalendarPage'
import { ConfirmationsPage } from './pages/ConfirmationsPage'
import { LoginPage } from './pages/LoginPage'
import { LogsPage } from './pages/LogsPage'
import { ClinicHoursSettingsPage, MessagesSettingsPage, SchedulingSettingsPage } from './pages/SettingsPage'
import { WhatsAppPage } from './pages/WhatsAppPage'

export default function App() {
  const { user, loading } = useAuth()

  if (loading) {
    return (
      <div className="login-page">
        <Spinner />
      </div>
    )
  }
  if (!user) return <LoginPage />

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/agenda" element={<CalendarPage />} />
        <Route path="/confirmacoes" element={<ConfirmationsPage />} />
        <Route path="/whatsapp" element={<WhatsAppPage />} />
        <Route path="/cobranca" element={<BillingPage />} />
        <Route path="/configuracoes" element={<SettingsRedirect />} />
        <Route path="/configuracoes/atendimento" element={<ClinicHoursSettingsPage />} />
        <Route path="/configuracoes/profissionais" element={<SchedulingSettingsPage />} />
        <Route path="/configuracoes/mensagens" element={<MessagesSettingsPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="*" element={<Navigate to="/agenda" replace />} />
      </Route>
    </Routes>
  )
}

/** /configuracoes (e o antigo ?aba=mensagens) -> subpágina */
function SettingsRedirect() {
  const [params] = useSearchParams()
  return <Navigate to={params.get('aba') === 'mensagens' ? '/configuracoes/mensagens' : '/configuracoes/atendimento'} replace />
}
