import type { Holder, TokenInfo } from '../cg/rest.js'
import type { FlowWindow, SecurityFlags } from '../protocol.js'
import type { G1Message, PoolStatsMessage, PoolWindow, TradeMessage } from '../stream/messages.js'
import { Series } from './series.js'

const HOUR = 60 * 60_000
export const INSIDER_WINDOW_MS = 10 * 60_000

export interface TokenStatic {
  mint: string
  symbol: string
  /** Whole tokens. Null when CoinGecko does not report it, which disables insider sizing. */
  supply: number | null
  pool: string | null
  /**
   * G2 and G5 describe the pool's base token. When ours is the quote token,
   * a "buy" on the wire is a sell of ours, so both feeds get flipped.
   */
  tokenIsBase: boolean
}

export interface InsiderSell {
  t: number
  wallet: string
  role: string
  pctOfSupply: number
  usd: number | null
  tx: string | null
}

export interface Stamped<T> {
  value: T
  at: number
}

/** Accounts that show up in holder lists but are venues, not people. */
const VENUE_LABEL = /raydium|orca|meteora|pump|jupiter|kamino|drift|marginfi|binance|coinbase|okx|bybit|kraken|kucoin|gate|mexc|bitget|htx|upbit|bridge|wormhole|burn|lock|vault|treasury|exchange|amm|pool|program/i
const VENUE_ADDRESSES = new Set([
  '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1', // Raydium authority v4
  'GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL', // Raydium vault authority
  '1nc1nerator11111111111111111111111111111111',
  '11111111111111111111111111111111',
])

const flow = (w: PoolWindow | null | undefined, flip: boolean): FlowWindow | null => {
  if (!w) return null
  const side = {
    buys: w.b ?? 0,
    sells: w.s ?? 0,
    buyers: w.by ?? 0,
    sellers: w.sl ?? 0,
    buyUsd: w.bvo ?? 0,
    sellUsd: w.svo ?? 0,
  }
  if (!flip) return side
  return {
    buys: side.sells,
    sells: side.buys,
    buyers: side.sellers,
    sellers: side.buyers,
    buyUsd: side.sellUsd,
    sellUsd: side.buyUsd,
  }
}

/**
 * Everything we know about one token's market, built up message by message.
 * No IO and no clock: every method takes the time it should believe, so a
 * recording replays through it exactly as the live stream did.
 */
export class TokenState {
  readonly price = new Series(65 * 60_000)
  readonly reserveTotal = new Series(65 * 60_000)
  readonly reserveTop = new Series(65 * 60_000)
  /** Net 5 min flow in USD, for the flow waveform. */
  readonly netFlow = new Series(65 * 60_000)
  readonly top10 = new Series(2 * HOUR, 20_000)

  change24h: Stamped<number> | null = null
  flow5m: Stamped<FlowWindow> | null = null
  flow15m: Stamped<FlowWindow> | null = null
  security: Stamped<SecurityFlags> | null = null
  securityBaseline: SecurityFlags | null = null
  holderCount: Stamped<number> | null = null
  /** Latest of anything that proves the feed for this token is alive. */
  lastDataAt: number | null = null
  lastTradeAt: number | null = null
  /** The pool CoinGecko's price stream is reporting the reserve of. */
  listedPool: string | null = null

  readonly insiders = new Map<string, string>()
  insiderSells: InsiderSell[] = []
  private readonly seenTx = new Set<string>()

  constructor(public meta: TokenStatic) {}

  applyPrice(m: G1Message, at: number) {
    this.lastDataAt = at
    if (typeof m.p === 'number') this.price.push(at, m.p)
    if (typeof m.tr === 'number') this.reserveTotal.push(at, m.tr)
    if (typeof m.pa === 'string') this.listedPool = m.pa
    // `r` is the reserve of the pool named in `pa`. It only belongs in our series when that is the pool we watch.
    if (typeof m.r === 'number' && this.watchesListedPool) this.reserveTop.push(at, m.r)
    if (typeof m.pp === 'number') this.change24h = { value: m.pp, at }
  }

  applyPoolStats(m: PoolStatsMessage, at: number) {
    this.lastDataAt = at
    const flip = !this.meta.tokenIsBase
    const m5 = flow(m.m5, flip)
    const m15 = flow(m.m15, flip)
    if (m5) {
      this.flow5m = { value: m5, at }
      this.netFlow.push(at, m5.buyUsd - m5.sellUsd)
    }
    if (m15) this.flow15m = { value: m15, at }
  }

  /** Returns the insider sell this trade amounted to, if any. */
  applyTrade(m: TradeMessage, at: number): InsiderSell | null {
    this.lastDataAt = at
    this.lastTradeAt = at
    if (m.tx) {
      if (this.seenTx.has(m.tx)) return null
      this.seenTx.add(m.tx)
      if (this.seenTx.size > 4_000) {
        const drop = [...this.seenTx].slice(0, 2_000)
        for (const tx of drop) this.seenTx.delete(tx)
      }
    }
    // The first frame after subscribing is the pool's last trade, which can be hours old.
    if (typeof m.t === 'number' && at - m.t > INSIDER_WINDOW_MS) return null

    const isSellOfOurs = this.meta.tokenIsBase ? m.ty === 's' : m.ty === 'b'
    if (!isSellOfOurs || !m.txf) return null
    const role = this.insiders.get(m.txf)
    if (!role) return null
    const amount = this.meta.tokenIsBase ? m.to : m.toq
    if (typeof amount !== 'number' || !this.meta.supply) return null

    const sell: InsiderSell = {
      t: at,
      wallet: m.txf,
      role,
      pctOfSupply: (amount / this.meta.supply) * 100,
      usd: m.vo ?? null,
      tx: m.tx ?? null,
    }
    this.insiderSells.push(sell)
    return sell
  }

  applyInfo(info: TokenInfo, at: number) {
    const flags: SecurityFlags = {
      mintAuthority: info.mintAuthority,
      freezeAuthority: info.freezeAuthority,
      honeypot: info.honeypot,
      gtScore: info.gtScore,
    }
    this.security = { value: flags, at }
    this.securityBaseline ??= flags
    if (info.holderCount !== null) this.holderCount = { value: info.holderCount, at }
    if (info.top10Pct !== null) this.top10.push(at, info.top10Pct)
    if (info.developerAddress) this.insiders.set(info.developerAddress, 'the developer wallet')
  }

  applyHolders(holders: Holder[], at: number) {
    const people = holders.filter(
      (h) => h.address !== this.meta.pool && !VENUE_ADDRESSES.has(h.address) && !(h.label && VENUE_LABEL.test(h.label)),
    )
    // Keep the developer's role; top holders that left the top 10 stop being watched.
    for (const [address, role] of this.insiders) if (role !== 'the developer wallet') this.insiders.delete(address)
    for (const [i, holder] of people.slice(0, 10).entries()) {
      if (!this.insiders.has(holder.address)) this.insiders.set(holder.address, `top holder #${i + 1}`)
    }
    const top10 = people.slice(0, 10).reduce((sum, h) => sum + (h.pct ?? 0), 0)
    if (people.length > 0) this.top10.push(at, top10)
  }

  /**
   * History on admission: recent one-minute closes, so the waveform is drawn
   * and a fall already under way is visible from the first second. Only
   * accepted while the series is empty, since samples must arrive in order.
   */
  backfillPrice(closes: { t: number; close: number }[]) {
    if (this.price.length > 0) return
    for (const point of closes) this.price.push(point.t, point.close)
  }

  /** A REST read standing in for a quiet stream: proves the lead is on. */
  applyLeadCheck(
    reading: { priceUsd: number | null; totalReserveUsd: number | null; topPool: { address: string; reserveUsd: number | null } | null },
    at: number,
  ) {
    this.lastDataAt = at
    if (reading.priceUsd !== null) this.price.push(at, reading.priceUsd)
    if (reading.totalReserveUsd !== null) this.reserveTotal.push(at, reading.totalReserveUsd)
    // REST and the stream can name different first pools for one token, so match on the address, not on being first.
    const top = reading.topPool
    if (top && top.reserveUsd !== null && (this.meta.pool === null || top.address === this.meta.pool)) {
      this.reserveTop.push(at, top.reserveUsd)
    }
  }

  /** False once the stream is seen reporting the reserve of a pool other than the one we watch. */
  get watchesListedPool(): boolean {
    return this.meta.pool === null || this.listedPool === null || this.listedPool === this.meta.pool
  }

  /** A REST read of the watched pool, for when the stream reports a different one. */
  applyPoolReserve(reserveUsd: number | null, at: number) {
    if (reserveUsd !== null) this.reserveTop.push(at, reserveUsd)
  }

  /** Call before evaluating so old insider sells fall out of the window. */
  prune(now: number) {
    if (this.insiderSells.length > 0 && now - this.insiderSells[0]!.t > INSIDER_WINDOW_MS) {
      this.insiderSells = this.insiderSells.filter((s) => now - s.t <= INSIDER_WINDOW_MS)
    }
  }

  /** Acknowledging a security change accepts the new state as the baseline. */
  rebaselineSecurity() {
    if (this.security) this.securityBaseline = this.security.value
  }
}
