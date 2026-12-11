import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CgSocket, type SocketLike } from '../src/stream/cg-socket.js'

type Handler = (arg?: unknown) => void

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = []
  readyState = 0
  sent: { command: string; identifier: string; data?: string }[] = []
  private handlers = new Map<string, Handler[]>()
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {
    FakeSocket.all.push(this)
  }
  on(event: string, cb: (arg: never) => void) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb as Handler])
    return this
  }
  private fire(event: string, arg?: unknown) {
    for (const cb of this.handlers.get(event) ?? []) cb(arg)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    this.readyState = 3
    this.fire('close', 1000)
  }
  terminate() {
    this.readyState = 3
  }
  /** The server's side of the handshake. */
  open() {
    this.readyState = 1
    this.fire('open')
    this.receive({ type: 'welcome' })
  }
  receive(frame: unknown) {
    this.fire('message', JSON.stringify(frame))
  }
  drop() {
    this.readyState = 3
    this.fire('close', 1006)
  }
  confirmAll() {
    for (const frame of [...this.sent]) {
      if (frame.command === 'subscribe') this.receive({ type: 'confirm_subscription', identifier: frame.identifier })
    }
  }
  get subscribes() {
    return this.sent.filter((f) => f.command === 'subscribe').map((f) => (JSON.parse(f.identifier) as { channel: string }).channel)
  }
  get actions() {
    return this.sent.filter((f) => f.command === 'message').map((f) => JSON.parse(f.data!) as Record<string, unknown>)
  }
}

const latest = () => FakeSocket.all.at(-1)!

describe('CgSocket', () => {
  let socket: CgSocket

  beforeEach(() => {
    vi.useFakeTimers()
    FakeSocket.all = []
    socket = new CgSocket({
      apiKey: 'test-key',
      createSocket: (url, headers) => new FakeSocket(url, headers),
      backoff: { baseMs: 1_000, maxMs: 8_000 },
    })
  })
  afterEach(() => {
    socket.stop()
    vi.useRealTimers()
  })

  it('sends the key as a header, never in the URL', () => {
    socket.start()
    expect(latest().headers).toEqual({ 'x-cg-pro-api-key': 'test-key' })
    expect(latest().url).not.toContain('test-key')
  })

  it('subscribes to a channel, then sets its addresses once confirmed', () => {
    socket.want('G1', 'solana', 'MintA')
    socket.start()
    latest().open()
    expect(latest().subscribes).toEqual(['OnchainSimpleTokenPrice'])
    expect(latest().actions).toEqual([])

    latest().confirmAll()
    expect(latest().actions).toEqual([{ 'network_id:token_addresses': ['solana:MintA'], action: 'set_tokens' }])
  })

  it('adds a subscription on a live socket without resubscribing the channel', () => {
    socket.want('G5', 'solana', 'PoolA')
    socket.start()
    latest().open()
    latest().confirmAll()
    socket.want('G5', 'solana', 'PoolB')
    expect(latest().subscribes).toEqual(['OnchainPoolStats'])
    expect(latest().actions.at(-1)).toMatchObject({ 'network_id:pool_addresses': ['solana:PoolB'], action: 'set_pools' })
  })

  it('reconnects after a drop and restores every subscription', () => {
    const events: string[] = []
    socket.on('up', () => events.push('up'))
    socket.on('down', () => events.push('down'))
    socket.want('G1', 'solana', 'MintA')
    socket.want('G5', 'solana', 'PoolA')
    socket.start()
    latest().open()
    latest().confirmAll()
    const first = latest()

    first.drop()
    expect(socket.status().downSince).not.toBeNull()
    vi.advanceTimersByTime(1_000)
    expect(latest()).not.toBe(first)

    latest().open()
    latest().confirmAll()
    expect(latest().subscribes.sort()).toEqual(['OnchainPoolStats', 'OnchainSimpleTokenPrice'])
    expect(latest().actions).toContainEqual({ 'network_id:token_addresses': ['solana:MintA'], action: 'set_tokens' })
    expect(latest().actions).toContainEqual({ 'network_id:pool_addresses': ['solana:PoolA'], action: 'set_pools' })
    expect(events).toEqual(['up', 'down', 'up'])
    expect(socket.status().downSince).toBeNull()
  })

  it('recycles a socket that has gone silent', () => {
    socket.start()
    latest().open()
    const first = latest()
    vi.advanceTimersByTime(41_000)
    expect(first.readyState).toBe(3)
    vi.advanceTimersByTime(1_000)
    expect(latest()).not.toBe(first)
  })

  it('passes data frames on and records when the last one arrived', () => {
    const seen: unknown[] = []
    socket.on('message', (m) => seen.push(m))
    socket.start()
    latest().open()
    latest().receive({ type: 'ping' })
    expect(seen).toEqual([])
    latest().receive({ c: 'G1', n: 'solana', ta: 'MintA', p: 1.5 })
    expect(seen).toEqual([{ c: 'G1', n: 'solana', ta: 'MintA', p: 1.5 }])
    expect(socket.status().lastDataAt).not.toBeNull()
  })

  it('refuses the 101st address on a channel', () => {
    for (let i = 0; i < 100; i++) expect(socket.want('G1', 'solana', `Mint${i}`)).toBe(true)
    expect(socket.want('G1', 'solana', 'OneTooMany')).toBe(false)
  })
})
