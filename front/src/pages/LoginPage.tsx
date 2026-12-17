import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth'
import { ErrorAlert, Field, Spinner } from '../components/ui'

export function LoginPage() {
  const { login } = useAuth()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await login(username, password)
    } catch (err) {
      setError(err)
      setPassword('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-page">
      <form className="card login-card stack" onSubmit={onSubmit}>
        <div className="stack" style={{ gap: 10, alignItems: 'center', textAlign: 'center', marginBottom: 6 }}>
          <img src="/favicon.svg" alt="" width={44} height={44} />
          <h1 style={{ fontSize: '1.3rem' }}>Consultai</h1>
          <p className="muted small">Entre para gerenciar as confirmações de consultas.</p>
        </div>
        <ErrorAlert error={error} />
        <Field label="Usuário" htmlFor="username">
          <input
            id="username"
            className="input"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
            required
          />
        </Field>
        <Field label="Senha" htmlFor="password">
          <input
            id="password"
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? <Spinner /> : 'Entrar'}
        </button>
      </form>
    </div>
  )
}
