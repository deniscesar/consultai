/**
 * Acesso aos serviços internos (whatsapp-service, scheduling-service).
 * As chaves ficam só aqui, no servidor.
 */

export class UpstreamError extends Error {
  constructor(
    readonly service: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`${service} respondeu ${status}`)
  }
}

export class ServiceUnavailableError extends Error {
  constructor(readonly service: string) {
    super(`Serviço ${service} indisponível`)
  }
}

export class ServiceClient {
  constructor(
    readonly name: string,
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  async call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      res = await fetch(new URL(path, this.baseUrl), {
        method,
        headers: {
          'x-api-key': this.apiKey,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      })
    } catch {
      throw new ServiceUnavailableError(this.name)
    }
    const text = await res.text()
    let data: unknown = undefined
    try {
      data = text ? JSON.parse(text) : undefined
    } catch {
      data = { error: text.slice(0, 300) }
    }
    if (!res.ok) throw new UpstreamError(this.name, res.status, data)
    return data as T
  }

  async isUp(): Promise<boolean> {
    try {
      const res = await fetch(new URL('/health', this.baseUrl), { signal: AbortSignal.timeout(3000) })
      return res.ok
    } catch {
      return false
    }
  }
}
