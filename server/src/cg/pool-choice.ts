import type { PoolSummary, TokenSummary } from './rest.js'

/** Below this a pool is too thin to say anything about a token's liquidity or order flow. */
export const DUST_RESERVE_USD = 1_000

/**
 * Whether the pool CoinGecko lists first for a token is one worth monitoring.
 * It usually is. The exceptions seen in live data: a drained pool listed ahead
 * of the funded ones, and for a token used as the quote side everywhere (SOL),
 * somebody else's pool where our token is not the one being traded.
 */
export function listedPoolIsSound(mint: string, summary: Pick<TokenSummary, 'topPool'>): boolean {
  const top = summary.topPool
  if (!top) return false
  // Unknown sides are taken as base, the same assumption the monitor makes.
  const tokenIsBase = top.baseToken === null || top.baseToken === mint
  return tokenIsBase && (top.reserveUsd ?? 0) >= DUST_RESERVE_USD
}

/**
 * The pool to monitor, from a token's pool list in CoinGecko's order.
 * Prefers pools that trade this token as the base, takes the first funded one,
 * and with no funded pool at all settles for the deepest.
 */
export function choosePool(mint: string, pools: PoolSummary[]): PoolSummary | null {
  const own = pools.filter((p) => p.baseToken === mint)
  const from = own.length > 0 ? own : pools
  const funded = from.find((p) => (p.reserveUsd ?? 0) >= DUST_RESERVE_USD)
  if (funded) return funded
  return from.reduce<PoolSummary | null>((best, p) => (best === null || (p.reserveUsd ?? 0) > (best.reserveUsd ?? 0) ? p : best), null)
}
