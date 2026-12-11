import { describe, expect, it } from 'vitest'
import { choosePool, listedPoolIsSound } from '../src/cg/pool-choice.js'
import type { PoolSummary } from '../src/cg/rest.js'
import { loadClip } from '../src/recorder/clip.js'
import { TokenState } from '../src/vitals/token-state.js'
import { fileURLToPath } from 'node:url'

const SOL = 'So11111111111111111111111111111111111111112'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const TOKEN = 'DmH4THCJFNSA6ivXk3YpcyPwkJmQTCuDQw4NCyTr6Ajt'

const pool = (address: string, reserveUsd: number | null, baseToken: string | null, quoteToken: string | null = SOL): PoolSummary => ({
  address,
  name: null,
  reserveUsd,
  createdAt: null,
  baseToken,
  quoteToken,
})

describe('listedPoolIsSound', () => {
  it('accepts a funded pool that trades the token as base', () => {
    expect(listedPoolIsSound(TOKEN, { topPool: pool('a', 468_592, TOKEN) })).toBe(true)
  })

  it('rejects a drained pool, the token as quote, and no pool at all', () => {
    expect(listedPoolIsSound(TOKEN, { topPool: pool('a', 0.0117, TOKEN) })).toBe(false)
    expect(listedPoolIsSound(SOL, { topPool: pool('a', 1_849_629_378, 'someone-elses-token', SOL) })).toBe(false)
    expect(listedPoolIsSound(TOKEN, { topPool: null })).toBe(false)
  })

  it('takes an unknown base side as ours, as the monitor does', () => {
    expect(listedPoolIsSound(TOKEN, { topPool: pool('a', 50_000, null) })).toBe(true)
  })
})

describe('choosePool', () => {
  it('skips pools that trade another token against ours', () => {
    // SOL as listed on 11 Dec 2026: three pools of an unrelated token came before SOL / USDC.
    const pools = [
      pool('phantom-1', 1_849_629_378, 'other', SOL),
      pool('phantom-2', 1_698_910_998, 'other', SOL),
      pool('sol-usdc', 14_301_970, SOL, USDC),
      pool('sol-usdc-2', 5_011_005, SOL, USDC),
    ]
    expect(choosePool(SOL, pools)?.address).toBe('sol-usdc')
  })

  it('keeps CoinGecko order among funded pools and passes over dust', () => {
    const pools = [pool('dust', 0.0117, TOKEN), pool('first-funded', 5_059, TOKEN), pool('deeper', 27_190, TOKEN)]
    expect(choosePool(TOKEN, pools)?.address).toBe('first-funded')
  })

  it('settles for the deepest pool when none is funded', () => {
    const pools = [pool('a', 12, TOKEN), pool('b', 417, TOKEN), pool('c', null, TOKEN)]
    expect(choosePool(TOKEN, pools)?.address).toBe('b')
  })

  it('falls back to any pool when the token is never the base, and to null with no pools', () => {
    expect(choosePool(TOKEN, [pool('q', 90_000, 'other', TOKEN)])?.address).toBe('q')
    expect(choosePool(TOKEN, [])).toBeNull()
  })
})

describe('TokenState reserve of the watched pool', () => {
  const state = (watched: string) => new TokenState({ mint: TOKEN, symbol: 'T', supply: null, pool: watched, tokenIsBase: true })
  const g1 = (pa: string, r: number) => ({ c: 'G1' as const, n: 'solana', ta: TOKEN, p: 1, r, tr: 40_000, pa })

  it('takes the stream reserve when the stream reports the watched pool', () => {
    const s = state('watched')
    s.applyPrice(g1('watched', 27_000), 1_000)
    expect(s.watchesListedPool).toBe(true)
    expect(s.reserveTop.last()?.v).toBe(27_000)
  })

  it('ignores the stream and lead-check reserve of a different pool, and takes REST reads of its own', () => {
    const s = state('watched')
    s.applyPrice(g1('listed', 0.0117), 1_000)
    s.applyLeadCheck({ priceUsd: 1, totalReserveUsd: 40_000, topPool: { address: 'listed', reserveUsd: 0.0117 } }, 2_000)
    expect(s.watchesListedPool).toBe(false)
    expect(s.reserveTop.length).toBe(0)
    expect(s.reserveTotal.last()?.v).toBe(40_000)

    s.applyPoolReserve(27_190, 3_000)
    expect(s.reserveTop.last()?.v).toBe(27_190)
  })

  it('takes a lead-check reserve for the watched pool even when the stream names another', () => {
    const s = state('watched')
    s.applyPrice(g1('listed', 5), 1_000)
    s.applyLeadCheck({ priceUsd: 1, totalReserveUsd: 40_000, topPool: { address: 'watched', reserveUsd: 26_000 } }, 2_000)
    expect(s.reserveTop.last()?.v).toBe(26_000)
  })
})

describe('recordings made before pool choice', () => {
  it('replay on the pool the recorded stream reports, not the emptied pool REST listed', () => {
    const clip = loadClip(fileURLToPath(new URL('../../recordings/sample/neuraworld-crash.jsonl', import.meta.url)))
    expect(clip.summary.topPool?.reserveUsd).toBeLessThan(10)
    expect(clip.summary.monitorPool?.address).toBe('4wRNNcZ4yVYvrKT52XPpBma2g8YvcoUMbX8XruGS8qK3')
  })
})
