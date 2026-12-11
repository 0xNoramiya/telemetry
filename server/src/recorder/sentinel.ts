import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'
import { choosePool, listedPoolIsSound } from '../cg/pool-choice.js'
import type { CgRest } from '../cg/rest.js'
import type { CreditGovernor } from '../stream/governor.js'
import type { StreamHub } from '../stream/hub.js'
import type { DataMessage, NewTokenMessage } from '../stream/messages.js'

export interface SentinelOptions {
  dir: string
  /** Pools watched at once. */
  slots: number
  /** Skip dust pools: a rug of a $300 pool teaches nothing. */
  minReserveUsd: number
  maxWatchMs: number
  /** Free the slot when a pool goes quiet. */
  deadAfterMs: number
  /** G2 messages recorded per pool before trades are dropped for that pool. */
  tradeCapPerPool: number
  admitEveryMs: number
  candidateMaxAgeMs: number
  /** Only pools younger than this are worth a slot: rugs happen early. */
  maxPoolAgeMs: number
  /** A pool this quiet after its first minutes gives the slot back. */
  minMessagesEarly: number
}

export const SENTINEL_DEFAULTS: Omit<SentinelOptions, 'dir'> = {
  slots: 4,
  minReserveUsd: 8_000,
  maxWatchMs: 30 * 60_000,
  deadAfterMs: 5 * 60_000,
  tradeCapPerPool: 1_500,
  admitEveryMs: 12_000,
  candidateMaxAgeMs: 10 * 60_000,
  maxPoolAgeMs: 6 * 60 * 60_000,
  minMessagesEarly: 30,
}

interface Watch {
  token: string
  pool: string
  symbol: string | null
  admittedAt: number
  lastMessageAt: number
  messages: number
  trades: number
  tradesOn: boolean
  peakReserve: number
  lastReserve: number | null
}

interface Candidate {
  token: string
  pool: string
  symbol: string | null
  event: NewTokenMessage['ty']
  seenAt: number
}

export type RecordingLine =
  | { rt: number; m: DataMessage }
  | { rt: number; meta: Record<string, unknown> & { event: string } }

/**
 * Records every stream message for a rotating handful of freshly launched
 * pools. New pools rug constantly, so leaving this running is how we get
 * genuine events to test the alarm rules against and to replay in the demo.
 *
 * Capture only: detection runs later over the files, through the same engine
 * the live beds use.
 */
export class SentinelRecorder {
  private readonly watches = new Map<string, Watch>()
  private readonly byPool = new Map<string, Watch>()
  private candidates: Candidate[] = []
  private readonly seen = new Set<string>()
  private stream: WriteStream | null = null
  private streamDay = ''
  private timer: NodeJS.Timeout | null = null
  private off: (() => void) | null = null
  private admitting = false
  private lastSeedAt = 0
  private paused = false
  private stats = { admitted: 0, rejected: 0, lines: 0 }

  constructor(
    private readonly hub: StreamHub,
    private readonly rest: CgRest,
    private readonly governor: CreditGovernor,
    private readonly options: SentinelOptions,
    private readonly log: (line: string) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  start() {
    if (this.timer) return
    mkdirSync(this.options.dir, { recursive: true })
    this.off = this.hub.on('recorder', (m, rt) => this.onMessage(m, rt))
    this.hub.watchNewTokens('recorder', ['launchpad_graduated'])
    this.timer = setInterval(() => void this.tick(), this.options.admitEveryMs)
    this.write({ rt: this.now(), meta: { event: 'recorder_start', options: { ...this.options, dir: undefined } } })
    this.log('sentinel recorder started')
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.off?.()
    this.off = null
    this.hub.watchNewTokens('recorder', null)
    for (const watch of [...this.watches.values()]) this.discharge(watch, 'recorder_stop')
    this.stream?.end()
    this.stream = null
  }

  status() {
    return {
      running: this.timer !== null,
      paused: this.paused,
      ...this.stats,
      candidates: this.candidates.length,
      watching: [...this.watches.values()].map((w) => ({
        token: w.token,
        pool: w.pool,
        symbol: w.symbol,
        minutes: Math.round((this.now() - w.admittedAt) / 6_000) / 10,
        messages: w.messages,
        reserve: w.lastReserve,
        peakReserve: w.peakReserve,
      })),
    }
  }

  private onMessage(message: DataMessage, rt: number) {
    if (message.c === 'G4') {
      if (!message.pa || this.seen.has(message.ta)) return
      this.seen.add(message.ta)
      this.candidates.push({ token: message.ta, pool: message.pa, symbol: message.tsy ?? null, event: message.ty, seenAt: rt })
      if (this.candidates.length > 200) this.candidates.shift()
      return
    }

    const watch = message.c === 'G1' ? this.watches.get(message.ta) : this.byPool.get(message.pa)
    if (!watch) return
    watch.lastMessageAt = rt
    watch.messages += 1
    if (message.c === 'G1' && typeof message.tr === 'number') {
      watch.lastReserve = message.tr
      if (message.tr > watch.peakReserve) watch.peakReserve = message.tr
    }
    if (message.c === 'G2') {
      watch.trades += 1
      if (watch.tradesOn && watch.trades >= this.options.tradeCapPerPool) {
        watch.tradesOn = false
        this.hub.release('recorder', 'G2', watch.pool)
        this.write({ rt, meta: { event: 'trades_capped', token: watch.token, pool: watch.pool } })
      }
    }
    this.write({ rt, m: message })
  }

  private async tick() {
    const now = this.now()
    for (const watch of [...this.watches.values()]) {
      if (now - watch.admittedAt > this.options.maxWatchMs) this.discharge(watch, 'max_watch')
      else if (now - watch.lastMessageAt > this.options.deadAfterMs) this.discharge(watch, 'quiet')
      else if (now - watch.admittedAt > 4 * 60_000 && watch.messages < this.options.minMessagesEarly) this.discharge(watch, 'quiet')
    }

    if (!this.governor.allowRecorder()) {
      if (!this.paused) {
        this.paused = true
        this.log('recorder credit cap reached, discharging all pools until the next UTC day')
        this.write({ rt: now, meta: { event: 'credit_cap' } })
        for (const watch of [...this.watches.values()]) this.discharge(watch, 'credit_cap')
        this.hub.watchNewTokens('recorder', null)
      }
      return
    }
    if (this.paused) {
      this.paused = false
      this.hub.watchNewTokens('recorder', ['launchpad_graduated'])
    }
    if (!this.governor.allowTrades()) {
      for (const watch of this.watches.values()) {
        if (!watch.tradesOn) continue
        watch.tradesOn = false
        this.hub.release('recorder', 'G2', watch.pool)
      }
    }

    if (this.admitting || this.watches.size >= this.options.slots) return
    this.admitting = true
    try {
      await this.admitNext()
    } catch (err) {
      this.log(`admit failed: ${(err as Error).message}`)
    } finally {
      this.admitting = false
    }
  }

  private async admitNext() {
    const now = this.now()
    this.candidates = this.candidates.filter((c) => now - c.seenAt < this.options.candidateMaxAgeMs)
    // Let the pool exist for a minute first so the indexer has a reserve figure.
    let index = this.candidates.findLastIndex((c) => now - c.seenAt > 60_000)
    if (index === -1) {
      await this.seedFromTrending(now)
      index = this.candidates.findLastIndex((c) => now - c.seenAt > 60_000)
      if (index === -1) return
    }
    const [candidate] = this.candidates.splice(index, 1)
    if (!candidate) return

    const { data } = await this.rest.tokens([candidate.token], 'recorder')
    let token = data[0]
    const reserve = token?.totalReserveUsd ?? 0
    if (!token?.topPool || reserve < this.options.minReserveUsd) {
      this.stats.rejected += 1
      return
    }
    // A token just off a launchpad can still list its emptied launch pool first.
    if (!listedPoolIsSound(token.address, token)) {
      const choice = choosePool(token.address, (await this.rest.tokenPools(token.address, 'recorder')).data)
      if (choice && choice.address !== token.topPool!.address) token = { ...token, monitorPool: choice }
    }

    const pool = (token.monitorPool ?? token.topPool!).address
    if (!this.hub.acquire('recorder', 'G1', token.address) || !this.hub.acquire('recorder', 'G5', pool)) {
      this.hub.release('recorder', 'G1', token.address)
      return
    }
    const tradesOn = this.governor.allowTrades() && this.hub.acquire('recorder', 'G2', pool)
    const watch: Watch = {
      token: token.address,
      pool,
      symbol: token.symbol ?? candidate.symbol,
      admittedAt: now,
      lastMessageAt: now,
      messages: 0,
      trades: 0,
      tradesOn,
      peakReserve: reserve,
      lastReserve: reserve,
    }
    this.watches.set(watch.token, watch)
    this.byPool.set(pool, watch)
    this.stats.admitted += 1
    this.write({ rt: now, meta: { event: 'admit', via: candidate.event, token, tradesOn } })
    this.log(`admit ${watch.symbol ?? watch.token} reserve $${Math.round(reserve)} (${candidate.event})`)

    // The insider set and security baseline, so a replay can raise the same alarms.
    const [info, holders] = await Promise.allSettled([
      this.rest.tokenInfo(token.address, 'recorder'),
      this.rest.topHolders(token.address, 'recorder'),
    ])
    if (info.status === 'fulfilled') {
      this.write({ rt: info.value.fetchedAt, meta: { event: 'token_info', token: token.address, info: info.value.data } })
    }
    if (holders.status === 'fulfilled') {
      this.write({ rt: holders.value.fetchedAt, meta: { event: 'top_holders', token: token.address, holders: holders.value.data } })
    }
  }

  /**
   * Graduations arrive on G4. For everything else, ask which young pools are
   * trading hardest right now: a new pool with a crowd in it is where liquidity
   * pulls and dumps happen, and it gives the alarm rules real data to chew on.
   */
  private async seedFromTrending(now: number) {
    if (now - this.lastSeedAt < 2 * 60_000) return
    this.lastSeedAt = now
    const { data } = await this.rest.trendingPools(1, 'recorder')
    const fresh = data
      .filter((pool) => {
        const age = pool.createdAt ? now - Date.parse(pool.createdAt) : Number.POSITIVE_INFINITY
        return pool.baseToken && age < this.options.maxPoolAgeMs && (pool.reserveUsd ?? 0) >= this.options.minReserveUsd
      })
      .sort((a, b) => (a.trades5m ?? 0) - (b.trades5m ?? 0))
    for (const pool of fresh) {
      const token = pool.baseToken!
      if (this.seen.has(token)) continue
      this.seen.add(token)
      // Backdated so it is eligible at once: the pool already has an indexed reserve.
      // Sorted ascending and popped from the end, so the busiest pool is admitted first.
      this.candidates.push({ token, pool: pool.address, symbol: pool.name?.split(' / ')[0] ?? null, event: 'dex_new', seenAt: now - 61_000 })
    }
  }

  private discharge(watch: Watch, reason: string) {
    this.hub.release('recorder', 'G1', watch.token)
    this.hub.release('recorder', 'G5', watch.pool)
    if (watch.tradesOn) this.hub.release('recorder', 'G2', watch.pool)
    this.watches.delete(watch.token)
    this.byPool.delete(watch.pool)
    this.write({
      rt: this.now(),
      meta: {
        event: 'discharge',
        reason,
        token: watch.token,
        pool: watch.pool,
        symbol: watch.symbol,
        messages: watch.messages,
        peakReserve: watch.peakReserve,
        lastReserve: watch.lastReserve,
      },
    })
    const fall = watch.peakReserve > 0 && watch.lastReserve !== null ? 1 - watch.lastReserve / watch.peakReserve : 0
    this.log(
      `discharge ${watch.symbol ?? watch.token} (${reason}) ${watch.messages} msgs, reserve ${Math.round(fall * 100)}% below peak`,
    )
  }

  private write(line: RecordingLine) {
    const day = new Date(line.rt).toISOString().slice(0, 10)
    if (day !== this.streamDay || !this.stream) {
      this.stream?.end()
      this.streamDay = day
      this.stream = createWriteStream(join(this.options.dir, `sentinel-${day}.jsonl`), { flags: 'a' })
    }
    this.stream.write(`${JSON.stringify(line)}\n`)
    this.stats.lines += 1
  }
}
