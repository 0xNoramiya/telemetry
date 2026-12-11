import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import {
  CHANNEL_NAME,
  isDataMessage,
  type ChannelCode,
  type DataMessage,
  type NewTokenMessage,
} from './messages.js'

export const STREAM_URL = 'wss://stream.coingecko.com/v1'
/** Per channel, per socket (CoinGecko self-serve plans). */
export const MAX_SUBSCRIPTIONS_PER_CHANNEL = 100

type AddressChannel = 'G1' | 'G2' | 'G5'
type NewTokenEvent = NewTokenMessage['ty']

/** The slice of `ws` we use, so tests can hand in a fake. */
export interface SocketLike {
  readyState: number
  send(data: string): void
  close(code?: number): void
  terminate?(): void
  on(event: 'open', cb: () => void): unknown
  on(event: 'message', cb: (data: unknown) => void): unknown
  on(event: 'close', cb: (code: number) => void): unknown
  on(event: 'error', cb: (err: Error) => void): unknown
  on(event: 'ping', cb: () => void): unknown
}

export interface CgSocketOptions {
  apiKey: string
  url?: string
  createSocket?: (url: string, headers: Record<string, string>) => SocketLike
  now?: () => number
  /** No frame of any kind for this long means the socket is dead. Server pings every 10 s. */
  silenceTimeoutMs?: number
  backoff?: { baseMs: number; maxMs: number }
  log?: (line: string) => void
}

export interface CgSocketStatus {
  connected: boolean
  /** Subscribed and streaming, not just TCP-open. */
  ready: boolean
  connects: number
  lastFrameAt: number | null
  lastDataAt: number | null
  downSince: number | null
  subscriptions: Record<ChannelCode, number>
}

interface Events {
  message: [DataMessage]
  up: []
  down: [{ code: number | null; reason: string }]
  rejected: [{ channel: ChannelCode; message: string }]
}

const identifier = (code: ChannelCode) => JSON.stringify({ channel: CHANNEL_NAME[code] })

/**
 * One socket, every channel.
 *
 * Callers declare what they want (`want`, `unwant`, `setNewTokenFilter`) and
 * the client reconciles that against the wire. A reconnect replays the whole
 * desired state, so nothing upstream has to know the socket ever dropped.
 */
export class CgSocket extends EventEmitter<Events> {
  private socket: SocketLike | null = null
  private readonly desired: Record<AddressChannel, Set<string>> = { G1: new Set(), G2: new Set(), G5: new Set() }
  private readonly sent: Record<AddressChannel, Set<string>> = { G1: new Set(), G2: new Set(), G5: new Set() }
  private newTokenFilter: { networks: string[]; events: NewTokenEvent[] } | null = null
  private readonly confirmed = new Set<ChannelCode>()
  private readonly requested = new Set<ChannelCode>()
  private attempt = 0
  private connects = 0
  private stopped = true
  private reconnectTimer: NodeJS.Timeout | null = null
  private watchdog: NodeJS.Timeout | null = null
  private lastFrameAt: number | null = null
  private lastDataAt: number | null = null
  private downSince: number | null = null
  private sentFilter: string | null = null
  private sentFilterSocket: SocketLike | null = null

  private readonly url: string
  private readonly now: () => number
  private readonly silenceTimeoutMs: number
  private readonly backoff: { baseMs: number; maxMs: number }
  private readonly log: (line: string) => void
  private readonly createSocket: (url: string, headers: Record<string, string>) => SocketLike

  constructor(private readonly options: CgSocketOptions) {
    super()
    this.url = options.url ?? STREAM_URL
    this.now = options.now ?? Date.now
    this.silenceTimeoutMs = options.silenceTimeoutMs ?? 35_000
    this.backoff = options.backoff ?? { baseMs: 1_000, maxMs: 60_000 }
    this.log = options.log ?? (() => {})
    this.createSocket =
      options.createSocket ?? ((url, headers) => new WebSocket(url, { headers }) as unknown as SocketLike)
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.downSince = this.now()
    this.connect()
  }

  stop() {
    this.stopped = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.watchdog) clearInterval(this.watchdog)
    this.reconnectTimer = null
    this.watchdog = null
    this.socket?.close(1000)
    this.socket = null
  }

  /** Subscribe an address on a channel. Returns false when the channel is full. */
  want(channel: AddressChannel, network: string, address: string): boolean {
    const key = `${network}:${address}`
    const set = this.desired[channel]
    if (set.has(key)) return true
    if (set.size >= MAX_SUBSCRIPTIONS_PER_CHANNEL) return false
    set.add(key)
    this.reconcile()
    return true
  }

  unwant(channel: AddressChannel, network: string, address: string) {
    if (this.desired[channel].delete(`${network}:${address}`)) this.reconcile()
  }

  wants(channel: AddressChannel, network: string, address: string) {
    return this.desired[channel].has(`${network}:${address}`)
  }

  setNewTokenFilter(filter: { networks: string[]; events: NewTokenEvent[] } | null) {
    this.newTokenFilter = filter
    this.reconcile()
  }

  status(): CgSocketStatus {
    return {
      connected: this.socket?.readyState === WebSocket.OPEN,
      ready: this.isReady(),
      connects: this.connects,
      lastFrameAt: this.lastFrameAt,
      lastDataAt: this.lastDataAt,
      downSince: this.downSince,
      subscriptions: {
        G1: this.desired.G1.size,
        G2: this.desired.G2.size,
        G4: this.newTokenFilter ? this.newTokenFilter.networks.length : 0,
        G5: this.desired.G5.size,
      },
    }
  }

  private isReady() {
    return this.socket?.readyState === WebSocket.OPEN && this.downSince === null
  }

  private connect() {
    if (this.stopped) return
    this.confirmed.clear()
    this.requested.clear()
    for (const set of Object.values(this.sent)) set.clear()

    const socket = this.createSocket(this.url, { 'x-cg-pro-api-key': this.options.apiKey })
    this.socket = socket
    this.lastFrameAt = this.now()

    socket.on('open', () => {
      if (socket !== this.socket) return
      this.connects += 1
      this.log(`socket open (connect #${this.connects})`)
      this.reconcile()
    })
    socket.on('ping', () => {
      this.lastFrameAt = this.now()
    })
    socket.on('message', (raw) => {
      if (socket !== this.socket) return
      this.lastFrameAt = this.now()
      this.handle(String(raw))
    })
    socket.on('error', (err) => this.log(`socket error: ${err.message}`))
    socket.on('close', (code) => {
      if (socket !== this.socket) return
      this.onDown(code, 'closed')
    })

    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = setInterval(() => {
      if (this.lastFrameAt !== null && this.now() - this.lastFrameAt > this.silenceTimeoutMs) {
        this.log(`no frames for ${this.silenceTimeoutMs} ms, recycling socket`)
        const dead = this.socket
        this.onDown(null, 'silent')
        dead?.terminate?.()
      }
    }, 5_000)
    this.watchdog.unref?.()
  }

  private onDown(code: number | null, reason: string) {
    this.socket = null
    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = null
    if (this.downSince === null) {
      this.downSince = this.now()
      this.emit('down', { code, reason })
    }
    if (this.stopped) return
    // Full jitter: after a CoinGecko deploy every client reconnects at once.
    const ceiling = Math.min(this.backoff.maxMs, this.backoff.baseMs * 2 ** this.attempt)
    const delay = Math.round(ceiling / 2 + (Math.random() * ceiling) / 2)
    this.attempt += 1
    this.log(`socket down (${reason}${code === null ? '' : ` ${code}`}), reconnecting in ${delay} ms`)
    this.reconnectTimer = setTimeout(() => this.connect(), delay)
    this.reconnectTimer.unref?.()
  }

  private handle(raw: string) {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.log(`unparseable frame: ${raw.slice(0, 120)}`)
      return
    }

    if (isDataMessage(parsed)) {
      this.lastDataAt = this.now()
      this.markUp()
      this.emit('message', parsed)
      return
    }

    const frame = parsed as { type?: string; identifier?: string; code?: number; message?: string }
    if (frame.type === 'ping' || frame.code === 3000) return
    if (frame.type === 'welcome') {
      this.markUp()
      return
    }
    if (frame.type === 'confirm_subscription' && frame.identifier) {
      const channel = channelFromIdentifier(frame.identifier)
      if (channel) {
        this.confirmed.add(channel)
        this.reconcile()
      }
      return
    }
    if (frame.type === 'reject_subscription' && frame.identifier) {
      const channel = channelFromIdentifier(frame.identifier)
      if (channel) this.emit('rejected', { channel, message: 'subscription rejected' })
      return
    }
    if (frame.code === 2000) return
    if (typeof frame.code === 'number') this.log(`stream code ${frame.code}: ${frame.message ?? ''}`)
  }

  private markUp() {
    if (this.downSince === null) return
    this.downSince = null
    this.attempt = 0
    this.emit('up')
  }

  /** Push the difference between what we want and what the wire has. */
  private reconcile() {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) return

    const needed: ChannelCode[] = []
    for (const channel of ['G1', 'G2', 'G5'] as const) {
      if (this.desired[channel].size > 0 || this.sent[channel].size > 0) needed.push(channel)
    }
    if (this.newTokenFilter) needed.push('G4')

    for (const channel of needed) {
      if (this.requested.has(channel)) continue
      this.requested.add(channel)
      socket.send(JSON.stringify({ command: 'subscribe', identifier: identifier(channel) }))
    }

    for (const channel of ['G1', 'G2', 'G5'] as const) {
      if (!this.confirmed.has(channel)) continue
      const want = this.desired[channel]
      const have = this.sent[channel]
      const add = [...want].filter((k) => !have.has(k))
      const remove = [...have].filter((k) => !want.has(k))
      const field = channel === 'G1' ? 'network_id:token_addresses' : 'network_id:pool_addresses'
      const noun = channel === 'G1' ? 'tokens' : 'pools'
      if (add.length > 0) {
        this.sendData(socket, channel, { [field]: add, action: `set_${noun}` })
        for (const k of add) have.add(k)
      }
      if (remove.length > 0) {
        this.sendData(socket, channel, { [field]: remove, action: `unset_${noun}` })
        for (const k of remove) have.delete(k)
      }
    }

    if (this.newTokenFilter && this.confirmed.has('G4')) {
      const signature = JSON.stringify(this.newTokenFilter)
      if (this.sentFilter !== signature || this.sentFilterSocket !== socket) {
        this.sendData(socket, 'G4', {
          network_ids: this.newTokenFilter.networks,
          event_types: this.newTokenFilter.events,
          action: 'set_filter',
        })
        this.sentFilter = signature
        this.sentFilterSocket = socket
      }
    }
  }

  private sendData(socket: SocketLike, channel: ChannelCode, data: Record<string, unknown>) {
    socket.send(JSON.stringify({ command: 'message', identifier: identifier(channel), data: JSON.stringify(data) }))
  }
}

function channelFromIdentifier(raw: string): ChannelCode | null {
  try {
    const name = (JSON.parse(raw) as { channel?: string }).channel
    for (const [code, channelName] of Object.entries(CHANNEL_NAME)) {
      if (channelName === name) return code as ChannelCode
    }
  } catch {
    // fall through
  }
  return null
}
