import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useContext, useEffect, type ReactNode } from 'react'
import { api, SESSION_EXPIRED_EVENT, type Me } from './api'

interface AuthContextValue {
  user: Me | null
  loading: boolean
  login: (username: string, password: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<Me>('/api/auth/me').catch(() => null),
    staleTime: 60_000,
  })

  useEffect(() => {
    const onExpired = () => queryClient.setQueryData(['me'], null)
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
  }, [queryClient])

  const value: AuthContextValue = {
    user: me.data ?? null,
    loading: me.isPending,
    login: async (username, password) => {
      const user = await api.post<Me>('/api/auth/login', { username, password })
      queryClient.setQueryData(['me'], user)
    },
    logout: async () => {
      await api.post('/api/auth/logout').catch(() => undefined)
      // marca "sem usuário" na mesma consulta que a tela observa (leva ao login)...
      await queryClient.cancelQueries()
      queryClient.setQueryData(['me'], null)
      // ...e só então descarta os dados das outras telas. Não usar queryClient.clear():
      // ele remove também a consulta ['me'] e a tela continua presa ao usuário antigo.
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' })
    },
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth fora do AuthProvider')
  return ctx
}
