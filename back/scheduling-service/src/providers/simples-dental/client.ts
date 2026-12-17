import type { Logger } from 'pino'

/** Resposta de POST /loginmultiplo */
interface LoginResponse {
  token: string
  profissionais: {
    id: number
    nome: string
    regra: string
    company: { id: number; nome: string; status: number; versao: number; urlMiniaturaLogo?: string }
    user: { id: number; token: string; tokenMaster: string; versao: number }
  }[]
}

export interface SimplesDentalSession {
  /** Token geral do login (igual ao tokenMaster) */
  masterToken: string
  /** Token do usuário na clínica escolhida */
  userToken: string
  userId: number
  professional: { id: number; name: string; role: string }
  company: { id: number; name: string }
}

export interface SimplesDentalCompany {
  companyId: number
  companyName: string
  companyStatus: number
  professionalId: number
  professionalName: string
  role: string
}

export class SimplesDentalError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

interface Options {
  baseUrl: string
  username: string
  password: string
  companyId?: number
  timeZone: string
  logger: Logger
}

/** User-Agent do navegador; usado nas chamadas e no fingerprint do login */
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36'

/** Mesmo formato que o navegador gera: base64("<user-agent>+<resolução>+<idioma>+<fuso>") */
function buildFingerprint(timeZone: string): string {
  return Buffer.from(`${USER_AGENT}+1680x1050+pt-BR+${timeZone}`).toString('base64')
}

/**
 * Cliente HTTP do Simples Dental: faz login, guarda o token da sessão
 * e refaz o login automaticamente quando ele expira.
 */
export class SimplesDentalClient {
  private session: SimplesDentalSession | null = null
  private companies: SimplesDentalCompany[] = []
  private loggingIn: Promise<SimplesDentalSession> | null = null
  private readonly fingerprint: string
  private readonly log: Logger

  constructor(private readonly opts: Options) {
    this.fingerprint = buildFingerprint(opts.timeZone)
    this.log = opts.logger.child({ module: 'simples-dental' })
  }

  /** Clínicas que o usuário pode acessar (sem tokens) */
  async listCompanies(): Promise<SimplesDentalCompany[]> {
    try {
      await this.getSession()
    } catch (err) {
      // se o login funcionou mas falta escolher a clínica, ainda dá para listar
      if (this.companies.length === 0) throw err
    }
    return this.companies
  }

  async getSession(): Promise<SimplesDentalSession> {
    if (this.session) return this.session
    // evita vários logins simultâneos
    this.loggingIn ??= this.login().finally(() => (this.loggingIn = null))
    return this.loggingIn
  }

  /**
   * Chamada autenticada à API. Se a resposta for 401, refaz o login e tenta de novo uma vez.
   */
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const session = await this.getSession()
      const res = await fetch(new URL(path, this.opts.baseUrl), {
        method,
        headers: {
          // só com corpo: a API responde 400 a GET com content-type
          ...(body !== undefined && { 'content-type': 'application/json' }),
          accept: 'application/json, text/plain, */*',
          'user-agent': USER_AGENT,
          ...this.authHeaders(session),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      })

      if (res.status === 401 && attempt === 0) {
        this.log.info('Sessão expirada, refazendo login')
        this.session = null
        continue
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        throw new SimplesDentalError(`${method} ${path} falhou: ${res.status} ${text.slice(0, 200)}`, res.status)
      }
      const text = await res.text()
      return (text ? JSON.parse(text) : undefined) as T
    }
  }

  // ---------------------------------------------------------------- internos

  /**
   * Headers de autenticação usados pelo sistema web do Simples Dental.
   * Usa o token do usuário na clínica escolhida (`profissionais[].user.token`),
   * que é o que identifica a clínica quando a conta tem acesso a mais de uma.
   */
  private authHeaders(session: SimplesDentalSession): Record<string, string> {
    return { 'x-auth-token': session.userToken, 'x-canary': 'false' }
  }

  private async login(): Promise<SimplesDentalSession> {
    const res = await fetch(new URL('/loginmultiplo', this.opts.baseUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/plain, */*',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({
        username: this.opts.username,
        password: this.opts.password,
        fingerprint: this.fingerprint,
      }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) {
      // não registra o corpo: pode conter dados da conta
      throw new SimplesDentalError(`Login no Simples Dental falhou (HTTP ${res.status})`, res.status)
    }
    const data = (await res.json()) as LoginResponse
    if (!data.token || !Array.isArray(data.profissionais) || data.profissionais.length === 0) {
      throw new SimplesDentalError('Resposta de login inesperada: nenhuma clínica disponível')
    }

    this.companies = data.profissionais.map((p) => ({
      companyId: p.company.id,
      companyName: p.company.nome,
      companyStatus: p.company.status,
      professionalId: p.id,
      professionalName: p.nome,
      role: p.regra,
    }))

    const { companyId } = this.opts
    const profile = companyId
      ? data.profissionais.find((p) => p.company.id === companyId)
      : data.profissionais.length === 1
        ? data.profissionais[0]
        : undefined

    if (!profile) {
      const list = this.companies.map((c) => `${c.companyId} (${c.companyName})`).join(', ')
      throw new SimplesDentalError(
        companyId
          ? `A clínica ${companyId} não está entre as disponíveis: ${list}`
          : `O usuário tem acesso a várias clínicas. Defina SIMPLES_DENTAL_COMPANY_ID com uma destas: ${list}`,
      )
    }

    this.session = {
      masterToken: data.token,
      userToken: profile.user.token,
      userId: profile.user.id,
      professional: { id: profile.id, name: profile.nome, role: profile.regra },
      company: { id: profile.company.id, name: profile.company.nome },
    }
    this.log.info({ company: this.session.company, professional: this.session.professional }, 'Login no Simples Dental ok')
    return this.session
  }
}
