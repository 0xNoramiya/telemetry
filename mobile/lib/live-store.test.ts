import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LiveStore } from './live-store'
import { DEFAULT_THRESHOLDS, WAVEFORM_POINTS, type Alarm, type Bed, type ServerEvent, type Waveforms } from './protocol'

class FakeSocket {
  static last: FakeSocket
  readyState = 0
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((message: { data: string }) => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.last = this
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  push(event: ServerEvent) {
    this.onmessage?.({ data: JSON.stringify(event) })
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
}

const sourced = <T>(value: T) => ({ value, source: 'test', at: 1 })

const bed = (id: string, alarms: Alarm[] = []): Bed => ({
  id,
  mint: `${id}mint`,
  symbol: id.toUpperCase(),
  name: null,
  imageUrl: null,
  decimals: 6,
  pool: null,
  label: 'LIVE',
  recordedAt: null,
  admittedAt: 1,
  status: 'stable',
  vitals: {
    price: sourced(1),
    priceChange5m: null,
    priceChange24h: sourced(0),
    reserveTop: sourced(1000),
    reserveTotal: sourced(1000),
    reserveChange5m: null,
    flow5m: sourced(null as never),
    flow15m: sourced(null as never),
    top10Pct: sourced(10),
    security: sourced(null as never),
    holderCount: sourced(1),
    insiderSold10mPct: sourced(0),
    insiderWatch: false,
    insiderCount: 0,
  },
  position: null,
  thresholds: DEFAULT_THRESHOLDS,
  alarms,
  admissionNotes: [],
})

const alarm = (id: string, bedId: string, patch: Partial<Alarm> = {}): Alarm => ({
  id,
  bedId,
  mint: 'm',
  symbol: 'S',
  kind: 'liquidity_arrest',
  priority: 'HIGH',
  soundAs: 'HIGH',
  label: 'DRILL',
  phase: 'active',
  title: 'Liquidity arrest',
  explanation: 'x',
  evidence: [],
  raisedAt: 1,
  conditionClearedAt: null,
  acknowledgedAt: null,
  silencedUntil: null,
  escalatedAt: null,
  endedAt: null,
  exitedAt: null,
  recordedAt: null,
  ...patch,
})

const wave = (endAt: number): Waveforms => ({
  endAt,
  price: new Array<number | null>(WAVEFORM_POINTS).fill(1),
  reserve: new Array<number | null>(WAVEFORM_POINTS).fill(1),
  flow: new Array<number | null>(WAVEFORM_POINTS).fill(0),
})

const hello = (beds: Bed[], endAt = 1000): ServerEvent => ({
  type: 'hello',
  beds,
  waveforms: Object.fromEntries(beds.map((b) => [b.id, wave(endAt)])),
  stream: { connected: true, lastDataAt: 1, downSince: null },
  serverTime: Date.now() + 5000,
})

describe('LiveStore', () => {
  let store: LiveStore

  beforeEach(() => {
    vi.useFakeTimers()
    store = new LiveStore('ws://test/beds/stream', (url) => new FakeSocket(url) as unknown as WebSocket)
    store.connect('tok')
  })
  afterEach(() => vi.useRealTimers())

  it('sends the session token and is not live until the first snapshot', () => {
    expect(FakeSocket.last.url).toBe('ws://test/beds/stream?token=tok')
    expect(store.getSnapshot()).toMatchObject({ link: 'connecting', loaded: false })
    FakeSocket.last.open()
    FakeSocket.last.push(hello([bed('a')]))
    const state = store.getSnapshot()
    expect(state).toMatchObject({ link: 'live', loaded: true })
    expect(state.beds.map((b) => b.id)).toEqual(['a'])
    expect(state.clockSkew).toBeGreaterThan(4000)
  })

  it('slides each waveform one point per pulse and ignores a replayed pulse', () => {
    FakeSocket.last.push(hello([bed('a')], 1000))
    FakeSocket.last.push({ type: 'pulse', at: 6000, points: { a: { price: 2, reserve: 900, flow: -5 } } })
    let w = store.getSnapshot().waves.a as Waveforms
    expect(w.price).toHaveLength(WAVEFORM_POINTS)
    expect(w.price.at(-1)).toBe(2)
    expect(w.reserve.at(-1)).toBe(900)
    expect(w.endAt).toBe(6000)

    FakeSocket.last.push({ type: 'pulse', at: 6000, points: { a: { price: 99, reserve: 1, flow: 1 } } })
    w = store.getSnapshot().waves.a as Waveforms
    expect(w.price.at(-1)).toBe(2)
  })

  it('adds, updates and removes beds', () => {
    FakeSocket.last.push(hello([bed('a')]))
    FakeSocket.last.push({ type: 'bed', bed: bed('b') })
    FakeSocket.last.push({ type: 'bed', bed: { ...bed('a'), status: 'high' } })
    expect(store.getSnapshot().beds.map((b) => `${b.id}:${b.status}`)).toEqual(['a:high', 'b:stable'])
    expect(store.getSnapshot().waves.b).toBeDefined()

    FakeSocket.last.push({ type: 'bed_removed', bedId: 'a' })
    expect(store.getSnapshot().beds.map((b) => b.id)).toEqual(['b'])
    expect(store.getSnapshot().waves.a).toBeUndefined()
  })

  it('keeps an alarm that belongs to no bed until it ends, and tells listeners', () => {
    const heard: string[] = []
    store.onAlarm((a, event) => heard.push(`${a.id}:${event}`))
    FakeSocket.last.push(hello([]))
    FakeSocket.last.push({ type: 'alarm', alarm: alarm('drill:1', 'drill'), event: 'raised' })
    expect(store.getSnapshot().floating.map((a) => a.id)).toEqual(['drill:1'])

    store.patchAlarm('drill:1', { silencedUntil: 99 })
    expect(store.getSnapshot().floating[0]?.silencedUntil).toBe(99)

    FakeSocket.last.push({ type: 'alarm', alarm: alarm('drill:1', 'drill', { phase: 'ended' }), event: 'ended' })
    expect(store.getSnapshot().floating).toEqual([])
    expect(heard).toEqual(['drill:1:raised', 'drill:1:ended'])
  })

  it('says it is offline when the socket drops, keeps the last numbers, and reconnects with backoff', () => {
    FakeSocket.last.push(hello([bed('a')]))
    const first = FakeSocket.last
    first.close()
    expect(store.getSnapshot()).toMatchObject({ link: 'offline', loaded: true })
    expect(store.getSnapshot().beds).toHaveLength(1)

    vi.advanceTimersByTime(999)
    expect(FakeSocket.last).toBe(first)
    vi.advanceTimersByTime(1)
    expect(FakeSocket.last).not.toBe(first)

    FakeSocket.last.push(hello([bed('a'), bed('b')]))
    expect(store.getSnapshot()).toMatchObject({ link: 'live' })
    expect(store.getSnapshot().beds).toHaveLength(2)
  })

  it('forgets everything on sign-out and does not reconnect', () => {
    FakeSocket.last.push(hello([bed('a')]))
    const socket = FakeSocket.last
    store.disconnect()
    expect(store.getSnapshot()).toMatchObject({ loaded: false, beds: [] })
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.last).toBe(socket)
  })
})
