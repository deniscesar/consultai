import { Navigate, Route, Routes } from 'react-router-dom'
import { useAuth } from './auth'
import { Layout } from './components/Layout'
import { Spinner } from './components/ui'
import { ConfirmationsPage } from './pages/ConfirmationsPage'
import { LoginPage } from './pages/LoginPage'
import { LogsPage } from './pages/LogsPage'
import { SettingsPage } from './pages/SettingsPage'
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
        <Route path="/confirmacoes" element={<ConfirmationsPage />} />
        <Route path="/whatsapp" element={<WhatsAppPage />} />
        <Route path="/configuracoes" element={<SettingsPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="*" element={<Navigate to="/confirmacoes" replace />} />
      </Route>
    </Routes>
  )
}
