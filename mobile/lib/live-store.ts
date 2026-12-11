import {
  WAVEFORM_POINTS,
  type Alarm,
  type AlarmEventKind,
  type Bed,
  type ServerEvent,
  type StreamHealth,
  type Waveforms,
} from './protocol'

/** Our link to the Telemetry server, as distinct from the server's link to CoinGecko. */
export type Link = 'connecting' | 'live' | 'offline'

export interface LiveState {
  link: Link
  /** True once the first snapshot has arrived. Before that there is nothing to show but a skeleton. */
  loaded: boolean
  beds: Bed[]
  waves: Record<string, Waveforms>
  /** Alarms that belong to no bed: a drill run before anything is admitted. */
  floating: Alarm[]
  /** The server's CoinGecko stream. */
  stream: StreamHealth | null
  /** serverTime minus Date.now(), so "12s ago" is right on a phone with a wrong clock. */
  clockSkew: number
}

type AlarmListener = (alarm: Alarm, event: AlarmEventKind) => void

const EMPTY: LiveState = {
  link: 'connecting',
  loaded: false,
  beds: [],
  waves: {},
  floating: [],
  stream: null,
  clockSkew: 0,
}

const emptyWave = (endAt: number): Waveforms => ({
  endAt,
  price: new Array<number | null>(WAVEFORM_POINTS).fill(null),
  reserve: new Array<number | null>(WAVEFORM_POINTS).fill(null),
  flow: new Array<number | null>(WAVEFORM_POINTS).fill(null),
})

/**
 * Holds everything the server pushes, outside React, so a pulse every five
 * seconds re-renders only the components that read what changed.
 */
export class LiveStore {
  private state: LiveState = EMPTY
  private readonly listeners = new Set<() => void>()
  private readonly alarmListeners = new Set<AlarmListener>()
  private socket: WebSocket | null = null
  private token: string | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private attempt = 0

  /** The socket constructor is passed in so tests can stand in for the network. */
  constructor(
    private readonly url: string,
    private readonly createSocket: (url: string) => WebSocket = (u) => new WebSocket(u),
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = () => this.state

  onAlarm(listener: AlarmListener) {
    this.alarmListeners.add(listener)
    return () => {
      this.alarmListeners.delete(listener)
    }
  }

  private set(patch: Partial<LiveState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  connect(token: string) {
    if (this.token === token && this.socket) return
    this.disconnect()
    this.token = token
    this.open()
  }

  disconnect() {
    this.token = null
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    const socket = this.socket
    this.socket = null
    socket?.close()
    this.state = EMPTY
    for (const listener of this.listeners) listener()
  }

  /** Called when the app returns to the foreground: mobile sockets die quietly in the background. */
  wake() {
    if (!this.token) return
    if (this.socket && this.socket.readyState === 1) return
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    this.attempt = 0
    this.open()
  }

  private open() {
    const token = this.token
    if (!token) return
    this.socket?.close()
    const socket = this.createSocket(`${this.url}?token=${token}`)
    this.socket = socket
    if (this.state.link !== 'live') this.set({ link: this.state.loaded ? 'offline' : 'connecting' })

    socket.onmessage = (message) => {
      if (socket !== this.socket) return
      let event: ServerEvent
      try {
        event = JSON.parse(String(message.data)) as ServerEvent
      } catch {
        return
      }
      this.apply(event)
    }
    socket.onopen = () => {
      if (socket !== this.socket) return
      this.attempt = 0
    }
    socket.onclose = () => {
      if (socket !== this.socket) return
      this.socket = null
      this.set({ link: 'offline' })
      if (!this.token) return
      const delay = Math.min(30_000, 1_000 * 2 ** this.attempt++)
      this.retry = setTimeout(() => this.open(), delay)
    }
    socket.onerror = () => socket.close()
  }

  private apply(event: ServerEvent) {
    switch (event.type) {
      case 'hello':
        this.set({
          link: 'live',
          loaded: true,
          floating: [],
          beds: event.beds,
          waves: event.waveforms,
          stream: event.stream,
          clockSkew: event.serverTime - Date.now(),
        })
        return
      case 'bed': {
        const exists = this.state.beds.some((b) => b.id === event.bed.id)
        const beds = exists
          ? this.state.beds.map((b) => (b.id === event.bed.id ? event.bed : b))
          : [...this.state.beds, event.bed]
        const waves = this.state.waves[event.bed.id]
          ? this.state.waves
          : { ...this.state.waves, [event.bed.id]: emptyWave(Date.now()) }
        this.set({ beds, waves })
        return
      }
      case 'bed_removed': {
        const { [event.bedId]: _gone, ...waves } = this.state.waves
        this.set({ beds: this.state.beds.filter((b) => b.id !== event.bedId), waves })
        return
      }
      case 'pulse': {
        const waves: Record<string, Waveforms> = { ...this.state.waves }
        for (const [bedId, point] of Object.entries(event.points)) {
          const wave = waves[bedId] ?? emptyWave(event.at)
          // A reconnect can replay the pulse the snapshot already contains.
          if (event.at <= wave.endAt && waves[bedId]) continue
          waves[bedId] = {
            endAt: event.at,
            price: [...wave.price.slice(1), point.price],
            reserve: [...wave.reserve.slice(1), point.reserve],
            flow: [...wave.flow.slice(1), point.flow],
          }
        }
        this.set({ waves })
        return
      }
      case 'alarm': {
        const { alarm } = event
        // Bed alarms arrive inside their bed. One with no bed is kept here until it ends.
        if (!this.state.beds.some((b) => b.id === alarm.bedId)) {
          const others = this.state.floating.filter((a) => a.id !== alarm.id)
          this.set({ floating: alarm.phase === 'ended' ? others : [...others, alarm] })
        }
        for (const listener of this.alarmListeners) listener(alarm, event.event)
        return
      }
      case 'stream':
        this.set({ stream: event.stream })
        return
    }
  }

  /** Optimistic local edits, so a tap is answered before the server confirms. */
  patchAlarm(alarmId: string, patch: Partial<Alarm>) {
    this.set({
      beds: this.state.beds.map((bed) =>
        bed.alarms.some((a) => a.id === alarmId)
          ? { ...bed, alarms: bed.alarms.map((a) => (a.id === alarmId ? { ...a, ...patch } : a)) }
          : bed,
      ),
      floating: this.state.floating.map((a) => (a.id === alarmId ? { ...a, ...patch } : a)),
    })
  }
}
