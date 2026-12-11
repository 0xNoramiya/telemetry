import { SOURCE, type FlowWindow, type SecurityFlags, type Sourced, type Vitals } from '../protocol.js'
import type { Series } from './series.js'
import type { TokenState } from './token-state.js'

const FIVE_MIN = 5 * 60_000

const sourced = <T>(value: T | null, source: string, at: number | null): Sourced<T> => ({ value, source, at })

/**
 * Percent change over the last 5 min, once we hold at least 4 of those minutes.
 * A price that has not moved sends few samples, so a reading from shortly before
 * the window counts as holding all of it.
 */
function change5m(series: Series, now: number): number | null {
  const last = series.last()
  if (!last) return null
  const before = series.at(now - FIVE_MIN)
  const held = before !== null && now - FIVE_MIN - before.t <= FIVE_MIN
  if (!held && series.coverage(now, FIVE_MIN) < 4 * 60_000) return null
  const then = before ?? series.max(now, FIVE_MIN)
  if (!then || then.v === 0) return null
  return ((last.v - then.v) / then.v) * 100
}

/** The numbers a bed shows, each with where it came from and when. */
export function buildVitals(state: TokenState, now: number, opts: { insiderWatch: boolean; sources?: { g1: string; g5: string; g2: string } }): Vitals {
  const src = opts.sources ?? { g1: SOURCE.g1, g5: SOURCE.g5, g2: SOURCE.g2 }
  const price = state.price.last()
  const total = state.reserveTotal.last()
  const top = state.reserveTop.last()
  const top10 = state.top10.last()
  const sold = state.insiderSells.reduce((sum, s) => sum + s.pctOfSupply, 0)
  return {
    price: sourced(price?.v ?? null, src.g1, price?.t ?? null),
    priceChange5m: change5m(state.price, now),
    priceChange24h: sourced(state.change24h?.value ?? null, src.g1, state.change24h?.at ?? null),
    reserveTop: sourced(top?.v ?? null, src.g1, top?.t ?? null),
    reserveTotal: sourced(total?.v ?? null, src.g1, total?.t ?? null),
    reserveChange5m: change5m(state.reserveTop.length > 0 ? state.reserveTop : state.reserveTotal, now),
    flow5m: sourced<FlowWindow>(state.flow5m?.value ?? null, src.g5, state.flow5m?.at ?? null),
    flow15m: sourced<FlowWindow>(state.flow15m?.value ?? null, src.g5, state.flow15m?.at ?? null),
    top10Pct: sourced(top10?.v ?? null, SOURCE.holders, top10?.t ?? null),
    security: sourced<SecurityFlags>(state.security?.value ?? null, SOURCE.info, state.security?.at ?? null),
    holderCount: sourced(state.holderCount?.value ?? null, SOURCE.info, state.holderCount?.at ?? null),
    insiderSold10mPct: sourced(opts.insiderWatch ? sold : null, src.g2, state.lastTradeAt),
    insiderWatch: opts.insiderWatch,
    insiderCount: state.insiders.size,
  }
}

/** Risk flags that were already true when the bed was admitted. Shown, never alarmed. */
export function admissionNotes(flags: SecurityFlags | null): string[] {
  if (!flags) return []
  const notes: string[] = []
  if (flags.mintAuthority !== null && flags.mintAuthority !== 'no') notes.push('Mint authority is active: supply can be inflated.')
  if (flags.freezeAuthority !== null && flags.freezeAuthority !== 'no') notes.push('Freeze authority is active: transfers can be frozen.')
  if (flags.honeypot === true) notes.push('Flagged as a honeypot.')
  if (flags.gtScore !== null && flags.gtScore < 30) notes.push(`Low GeckoTerminal score (${flags.gtScore.toFixed(0)}).`)
  return notes
}
