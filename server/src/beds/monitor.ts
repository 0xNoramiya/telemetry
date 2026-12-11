import type { TokenSummary } from '../cg/rest.js'
import { PULSE_MS, SOURCE, WAVEFORM_POINTS, type DataLabel, type Waveforms } from '../protocol.js'
import type { Series } from '../vitals/series.js'
import { TokenState } from '../vitals/token-state.js'

export interface MonitorMeta {
  mint: string
  symbol: string
  name: string | null
  imageUrl: string | null
  decimals: number
}

/**
 * One token under observation. Live monitors are shared by every bed on that
 * mint and fed by the stream hub. Replay monitors belong to a single bed and
 * are fed from a recording.
 */
export class Monitor {
  readonly state: TokenState
  /** Beds attached. */
  refs = 0
  /** Beds attached that are entitled to insider watch. */
  tradeRefs = 0
  tradesOn = false
  lastInfoAt = 0
  lastHoldersAt = 0
  lastLeadCheckAt = 0
  lastPoolReadAt = 0
  /** We picked this pool ourselves, so nothing promises the stream will report its reserve. */
  readonly ownPool: boolean
  /** Replay only: no more data will arrive, so stop evaluating. */
  finished = false

  constructor(
    readonly meta: MonitorMeta,
    summary: Pick<TokenSummary, 'supply' | 'topPool' | 'monitorPool'>,
    readonly label: DataLabel = 'LIVE',
    /** Replay only: maps a time on our clock to when it was recorded. */
    readonly recordedAtOf: ((t: number) => number) | null = null,
    readonly speed = 1,
  ) {
    const pool = summary.monitorPool ?? summary.topPool
    this.ownPool = Boolean(summary.monitorPool)
    this.state = new TokenState({
      mint: meta.mint,
      symbol: meta.symbol,
      supply: summary.supply,
      pool: pool?.address ?? null,
      // With no pool metadata, assume base: that is how GeckoTerminal lists nearly every token's top pool.
      tokenIsBase: pool?.baseToken ? pool.baseToken === meta.mint : true,
    })
  }

  get pool() {
    return this.state.meta.pool
  }

  /** Where the numbers on this bed come from, for evidence and the sources view. */
  get sources() {
    if (this.label === 'REPLAY') return { g1: `${SOURCE.replay} (G1)`, g5: `${SOURCE.replay} (G5)`, g2: `${SOURCE.replay} (G2)` }
    return { g1: SOURCE.g1, g5: SOURCE.g5, g2: SOURCE.g2 }
  }

  /** The liquidity trace follows the monitored pool: it is the fresher figure, and where an exit would land. */
  private get liquidity() {
    return this.state.reserveTop.length > 0 ? this.state.reserveTop : this.state.reserveTotal
  }

  waveforms(now: number): Waveforms {
    const endAt = Math.floor(now / PULSE_MS) * PULSE_MS
    const sample = (series: Series) => {
      const out: (number | null)[] = new Array(WAVEFORM_POINTS)
      for (let i = 0; i < WAVEFORM_POINTS; i++) {
        out[i] = series.at(endAt - (WAVEFORM_POINTS - 1 - i) * PULSE_MS)?.v ?? null
      }
      return out
    }
    return { endAt, price: sample(this.state.price), reserve: sample(this.liquidity), flow: sample(this.state.netFlow) }
  }

  pulse() {
    return {
      price: this.state.price.last()?.v ?? null,
      reserve: this.liquidity.last()?.v ?? null,
      flow: this.state.netFlow.last()?.v ?? null,
    }
  }
}
