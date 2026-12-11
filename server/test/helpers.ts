import { DEFAULT_THRESHOLDS, type Thresholds } from '../src/protocol.js'
import type { PoolWindow } from '../src/stream/messages.js'
import { evaluateConditions, type ConditionEval, type EvalContext } from '../src/vitals/conditions.js'
import { TokenState } from '../src/vitals/token-state.js'

export const T0 = Date.UTC(2026, 11, 10, 12, 0, 0)
export const MINT = 'MintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
export const POOL = 'PoolAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
export const DEV = 'DevAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

export const thresholds = (patch: Partial<Thresholds> = {}): Thresholds => ({ ...structuredClone(DEFAULT_THRESHOLDS), ...patch })

export const newState = (over: Partial<TokenState['meta']> = {}) =>
  new TokenState({ mint: MINT, symbol: 'TEST', supply: 1_000_000_000, pool: POOL, tokenIsBase: true, ...over })

export const ctx = (over: Partial<EvalContext> = {}): EvalContext => ({ positionUsd: null, socketDownSince: null, ...over })

/** Feed one G1 sample per second from `fromSec` to `toSec`, values from `at(sec)`. */
export function feedPrice(
  state: TokenState,
  fromSec: number,
  toSec: number,
  at: (sec: number) => { p?: number; tr?: number; r?: number },
) {
  for (let s = fromSec; s <= toSec; s++) {
    const v = at(s)
    state.applyPrice({ c: 'G1', n: 'solana', ta: MINT, p: v.p ?? 1, tr: v.tr ?? 100_000, r: v.r ?? v.tr ?? 100_000 }, T0 + s * 1_000)
  }
}

export const window = (w: Partial<PoolWindow> = {}): PoolWindow => ({ b: 10, s: 10, by: 8, sl: 8, bvo: 5_000, svo: 5_000, ...w })

export function feedStats(state: TokenState, sec: number, m5: Partial<PoolWindow>, m15: Partial<PoolWindow> = m5) {
  state.applyPoolStats({ c: 'G5', n: 'solana', pa: POOL, m5: window(m5), m15: window(m15) }, T0 + sec * 1_000)
}

export const evalAt = (state: TokenState, sec: number, t = thresholds(), c = ctx()) => evaluateConditions(state, t, c, T0 + sec * 1_000)

export const pick = (evals: ConditionEval[], kind: ConditionEval['kind']) => {
  const found = evals.find((e) => e.kind === kind)
  if (!found) throw new Error(`no evaluation for ${kind}`)
  return found
}
