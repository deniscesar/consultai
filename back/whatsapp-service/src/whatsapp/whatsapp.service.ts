import { EventEmitter } from 'node:events'
import { rm, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Boom } from '@hapi/boom'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  getInteractiveResponse,
  isPnUser,
  makeCacheableSignalKeyStore,
  useSqliteAuthState,
  type AnyMessageContent,
  type ReplyButtonsOptions,
  type WAMessage,
  type WAMessageKey,
  type WASocket,
  type proto,
} from 'baileys'
import type { Logger } from 'pino'
import QRCode from 'qrcode'
import { normalizePhone, phoneFromJid } from './phone.js'

export type WhatsAppStatus =
  | 'disconnected' // ainda não iniciado ou parado
  | 'connecting'
  | 'waiting_qr' // aguardando leitura do QR code
  | 'connected'
  | 'stopped' // parado por erro que exige ação manual (ex.: sessão aberta em outro lugar)

export interface IncomingMessage {
  id: string
  /** Telefone do remetente (só dígitos com DDI), quando conhecido */
  phone: string | null
  jid: string
  /** Texto digitado, ou o rótulo do botão clicado */
  text: string
  /** Id do botão clicado, quando a mensagem é resposta a botões */
  buttonId?: string
  /** Id da mensagem que foi respondida (citada), se houver */
  quotedId?: string
  timestamp: Date
}

export interface SentMessage {
  id: string
  jid: string
}

export class WhatsAppError extends Error {
  constructor(
    message: string,
    readonly code: 'NOT_CONNECTED' | 'INVALID_PHONE' | 'NOT_ON_WHATSAPP',
  ) {
    super(message)
  }
}

interface Options {
  sessionDbPath: string
  sendIntervalMs: number
  /**
   * Só para testes: processa respostas na conversa consigo mesmo ("Você"), para
   * testar os botões usando o próprio número conectado. Mensagens enviadas pelo
   * serviço continuam ignoradas.
   */
  allowSelfChat?: boolean
  logger: Logger
}

/** Intervalo mínimo entre quaisquer duas mensagens (inclusive respostas) */
const MIN_GAP_MS = 1500

interface SendJob {
  phone: string
  content: AnyMessageContent
  resolve: (m: SentMessage) => void
  reject: (err: unknown) => void
}

/** Quantas mensagens enviadas guardamos em memória para reenvio (getMessage). */
const SENT_CACHE_SIZE = 500

/**
 * Mantém uma conexão com o WhatsApp via Baileys: QR code, reconexão,
 * envio de texto em fila (com intervalo mínimo) e recebimento de mensagens.
 *
 * Eventos:
 *  - 'status'  (status: WhatsAppStatus)
 *  - 'message' (msg: IncomingMessage)
 */
export class WhatsAppService extends EventEmitter {
  private sock: WASocket | null = null
  private closeAuth: (() => void) | null = null
  private status: WhatsAppStatus = 'disconnected'
  private qr: string | null = null
  private reconnectAttempts = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private stopping = false
  /** Respostas a pacientes: furam a fila, sem o intervalo longo */
  private readonly replyQueue: SendJob[] = []
  /** Envios em massa (pedidos de confirmação): respeitam sendIntervalMs entre si */
  private readonly bulkQueue: SendJob[] = []
  private draining = false
  private lastSendAt = 0
  private lastBulkAt = 0
  private readonly sentCache = new Map<string, proto.IMessage>()
  private readonly log: Logger

  constructor(private opts: Options) {
    super()
    this.log = opts.logger.child({ module: 'whatsapp' })
  }

  /** Altera o intervalo mínimo entre envios (configurável pelo painel) */
  setSendInterval(ms: number): void {
    this.opts.sendIntervalMs = ms
  }

  getStatus(): { status: WhatsAppStatus; qr: string | null; phone: string | null } {
    const id = this.sock?.user?.id
    return { status: this.status, qr: this.qr, phone: id ? phoneFromJid(id) : null }
  }

  /** QR code atual como imagem PNG em data URL (para exibir no front). */
  async getQrDataUrl(): Promise<string | null> {
    return this.qr ? QRCode.toDataURL(this.qr) : null
  }

  async start(): Promise<void> {
    if (this.sock) return
    this.stopping = false
    this.setStatus('connecting')

    await mkdir(dirname(this.opts.sessionDbPath), { recursive: true })
    const { state, saveCreds, close } = await useSqliteAuthState({ dbPath: this.opts.sessionDbPath })
    this.closeAuth = close

    // O Baileys é verboso; usamos um logger próprio em nível "warn".
    const baileysLogger = this.log.child({ lib: 'baileys' }, { level: 'warn' })

    const sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) },
      logger: baileysLogger,
      browser: Browsers.macOS('Consultai'),
      markOnlineOnConnect: false, // não "rouba" as notificações do celular da clínica
      syncFullHistory: false,
      getMessage: async (key: WAMessageKey) => (key.id ? this.sentCache.get(key.id) : undefined),
    })
    this.sock = sock

    sock.ev.on('creds.update', saveCreds)

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update

      if (qr) {
        this.qr = qr
        this.setStatus('waiting_qr')
        void QRCode.toString(qr, { type: 'terminal', small: true }).then((s) =>
          console.log(`\nEscaneie no WhatsApp > Aparelhos conectados:\n${s}`),
        )
      }

      if (connection === 'open') {
        this.qr = null
        this.reconnectAttempts = 0
        this.setStatus('connected')
        this.log.info({ phone: this.getStatus().phone }, 'WhatsApp conectado')
      }

      if (connection === 'close') {
        const code = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode
        void this.handleClose(code)
      }
    })

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return // 'append' = histórico, não é mensagem nova
      for (const m of messages) this.handleIncoming(m)
    })
  }

  /** Encerra a conexão sem apagar a sessão. */
  async stop(): Promise<void> {
    this.stopping = true
    this.clearReconnectTimer()
    this.teardownSocket()
    this.setStatus('disconnected')
  }

  /** Desconecta o aparelho no WhatsApp, apaga a sessão e gera um novo QR. */
  /**
   * Desconecta o número, apaga a sessão e já inicia uma nova. Espera o novo QR code
   * (até `waitMs`) para o painel poder mostrá-lo na hora.
   */
  async logout(waitMs = 15_000): Promise<void> {
    // o fechamento é tratado aqui, não em handleClose (evita reiniciar duas vezes)
    this.stopping = true
    this.clearReconnectTimer()
    if (this.sock && this.status === 'connected') {
      // avisa o WhatsApp (some de "Aparelhos conectados" no celular)
      await this.sock.logout().catch((err: unknown) => this.log.warn({ err }, 'Falha ao avisar o logout ao WhatsApp'))
    }
    this.teardownSocket()
    await this.resetSession()
    this.setStatus('connecting')
    this.log.info('WhatsApp desconectado pelo painel. Gerando novo QR code.')

    const ready = new Promise<void>((resolve) => {
      const onStatus = (st: WhatsAppStatus) => {
        if (st === 'waiting_qr' || st === 'connected' || st === 'stopped') done()
      }
      const done = () => {
        clearTimeout(timer)
        this.off('status', onStatus)
        resolve()
      }
      const timer = setTimeout(done, waitMs)
      this.on('status', onStatus)
    })
    await this.start()
    await ready
  }

  /**
   * Verifica se o telefone tem WhatsApp e retorna o JID correto.
   * Se já receber um JID (ex.: de uma mensagem recebida), devolve como está.
   */
  async resolveJid(phone: string): Promise<string> {
    const sock = this.requireConnected()
    if (phone.includes('@')) return phone
    const normalized = normalizePhone(phone)
    if (!normalized) throw new WhatsAppError(`Telefone inválido: ${phone}`, 'INVALID_PHONE')

    // onWhatsApp devolve o JID real; no Brasil isso resolve números
    // antigos cadastrados sem o nono dígito.
    const [result] = (await sock.onWhatsApp(normalized)) ?? []
    if (!result?.exists) {
      throw new WhatsAppError(`O número ${normalized} não tem WhatsApp`, 'NOT_ON_WHATSAPP')
    }
    return result.jid
  }

  /** Envia uma mensagem de texto. */
  sendText(phone: string, text: string): Promise<SentMessage> {
    return this.send(phone, { text })
  }

  /**
   * Envia texto com botões de resposta (reply buttons / buttonsMessage).
   * Atenção: renderizam no Android e no WhatsApp Web (com aviso "secure service from Meta");
   * no iPhone não há garantia. Sempre inclua no texto uma alternativa de resposta digitada.
   */
  sendReplyButtons(phone: string, replyButtons: ReplyButtonsOptions, opts?: { bulk?: boolean }): Promise<SentMessage> {
    return this.send(phone, { replyButtons }, opts)
  }

  /** Mensagens em massa aguardando envio */
  pendingBulk(): number {
    return this.bulkQueue.length
  }

  /**
   * Envia qualquer conteúdo, por fila. Duas prioridades:
   *  - bulk (pedidos de confirmação): no mínimo `sendIntervalMs` entre um e outro,
   *    para reduzir o risco de bloqueio do número;
   *  - demais (respostas ao paciente): passam na frente, com só um pequeno respiro.
   */
  send(phone: string, content: AnyMessageContent, opts?: { bulk?: boolean }): Promise<SentMessage> {
    return new Promise<SentMessage>((resolve, reject) => {
      ;(opts?.bulk ? this.bulkQueue : this.replyQueue).push({ phone, content, resolve, reject })
      void this.drain()
    })
  }

  private async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      for (;;) {
        const isReply = this.replyQueue.length > 0
        if (!isReply && this.bulkQueue.length === 0) break
        const readyAt = isReply
          ? this.lastSendAt + MIN_GAP_MS
          : Math.max(this.lastSendAt + MIN_GAP_MS, this.lastBulkAt + this.opts.sendIntervalMs)
        const wait = readyAt - Date.now()
        if (wait > 0) {
          // espera em passos curtos: uma resposta que chegar no meio passa na frente
          await new Promise((r) => setTimeout(r, Math.min(wait, 500)))
          continue
        }
        const job = (isReply ? this.replyQueue : this.bulkQueue).shift()!
        try {
          job.resolve(await this.sendNow(job.phone, job.content))
        } catch (err) {
          job.reject(err) // um envio com erro não trava a fila
        } finally {
          this.lastSendAt = Date.now()
          if (!isReply) this.lastBulkAt = this.lastSendAt
        }
      }
    } finally {
      this.draining = false
    }
  }

  private async sendNow(phone: string, content: AnyMessageContent): Promise<SentMessage> {
    const jid = await this.resolveJid(phone)
    const sock = this.requireConnected()
    await sock.presenceSubscribe(jid).catch(() => undefined)
    const sent = await sock.sendMessage(jid, content)
    if (!sent?.key.id) throw new Error('O WhatsApp não retornou o id da mensagem enviada')
    this.rememberSent(sent)
    this.log.info({ jid, id: sent.key.id }, 'Mensagem enviada')
    return { id: sent.key.id, jid }
  }

  // ---------------------------------------------------------------- internos

  private async handleClose(code: number | undefined): Promise<void> {
    this.teardownSocket()
    if (this.stopping) return

    switch (code) {
      case DisconnectReason.loggedOut:
        this.log.warn('Sessão encerrada no celular. Apagando sessão e gerando novo QR.')
        await this.resetSession()
        return this.start()

      case DisconnectReason.connectionReplaced:
        this.log.error('Sessão aberta em outro processo/servidor. Conexão parada.')
        return this.setStatus('stopped')

      case DisconnectReason.forbidden:
      case DisconnectReason.multideviceMismatch:
        this.log.error({ code }, 'WhatsApp recusou a conexão. Verifique o número. Conexão parada.')
        return this.setStatus('stopped')

      case DisconnectReason.restartRequired:
        // normal logo após ler o QR code
        return this.start()

      default: {
        const delay = Math.min(1000 * 2 ** this.reconnectAttempts, 60_000)
        this.reconnectAttempts++
        this.log.warn({ code, delay }, 'Conexão caiu. Reconectando…')
        this.setStatus('connecting')
        this.clearReconnectTimer()
        this.reconnectTimer = setTimeout(() => void this.start(), delay)
      }
    }
  }

  private handleIncoming(m: WAMessage): void {
    if (!m.key.remoteJid || !m.key.id) return
    const jid = m.key.remoteJid
    if (jid.endsWith('@g.us') || jid === 'status@broadcast') return // ignora grupos e status

    const selfChat = this.isSelfChat(jid)
    if (m.key.fromMe) {
      // mensagens nossas só contam no modo de teste, na conversa consigo mesmo,
      // e nunca as que o próprio serviço enviou
      if (!this.opts.allowSelfChat) return
      if (!selfChat || this.sentCache.has(m.key.id)) {
        this.log.debug(
          { jidType: jid.split('@')[1], selfChat, sentByService: this.sentCache.has(m.key.id) },
          'Mensagem própria ignorada',
        )
        return
      }
    }

    // Respostas a botões/listas vêm normalizadas por getInteractiveResponse
    const response = getInteractiveResponse(m)
    let buttonId: string | undefined
    let text: string | undefined
    if (response?.type === 'buttons' || response?.type === 'template') {
      buttonId = response.id
      text = response.text
    } else if (response?.type === 'list') {
      buttonId = response.id
      text = response.title
    } else if (response?.type === 'native_flow') {
      buttonId = response.id
      text = response.name
    } else {
      text = m.message?.conversation ?? m.message?.extendedTextMessage?.text ?? undefined
    }
    if (!text && !buttonId) return

    // Em contas novas o remoteJid pode vir como LID (@lid); o telefone fica em remoteJidAlt.
    const pnJid = isPnUser(jid) ? jid : m.key.remoteJidAlt
    const msg: IncomingMessage = {
      id: m.key.id,
      jid,
      phone: selfChat ? this.getStatus().phone : pnJid ? phoneFromJid(pnJid) : null,
      text: text ?? '',
      buttonId,
      quotedId: response?.quotedId ?? m.message?.extendedTextMessage?.contextInfo?.stanzaId ?? undefined,
      timestamp: new Date(Number(m.messageTimestamp ?? Date.now() / 1000) * 1000),
    }
    this.log.info({ phone: msg.phone, id: msg.id, buttonId }, 'Mensagem recebida')
    this.emit('message', msg)
  }

  /** A conversa é com o próprio número conectado ("Você")? */
  private isSelfChat(jid: string): boolean {
    const user = this.sock?.user
    if (!user) return false
    const own = [user.id, user.lid].filter((j): j is string => !!j).map(phoneFromJid)
    return own.includes(phoneFromJid(jid))
  }

  private rememberSent(msg: WAMessage): void {
    if (!msg.key.id || !msg.message) return
    this.sentCache.set(msg.key.id, msg.message)
    if (this.sentCache.size > SENT_CACHE_SIZE) {
      this.sentCache.delete(this.sentCache.keys().next().value!)
    }
  }

  private requireConnected(): WASocket {
    if (!this.sock || this.status !== 'connected') {
      throw new WhatsAppError('WhatsApp não está conectado', 'NOT_CONNECTED')
    }
    return this.sock
  }

  private teardownSocket(): void {
    if (this.sock) {
      this.sock.ev.removeAllListeners('connection.update')
      this.sock.ev.removeAllListeners('messages.upsert')
      this.sock.ev.removeAllListeners('creds.update')
      this.sock.end(undefined)
      this.sock = null
    }
    this.closeAuth?.()
    this.closeAuth = null
  }

  private async resetSession(): Promise<void> {
    const p = this.opts.sessionDbPath
    await Promise.all([p, `${p}-wal`, `${p}-shm`].map((f) => rm(f, { force: true })))
    this.qr = null
    this.stopping = false
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private setStatus(status: WhatsAppStatus): void {
    if (this.status === status) return
    this.status = status
    this.emit('status', status)
  }
}
