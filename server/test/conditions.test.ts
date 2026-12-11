import { describe, expect, it } from 'vitest'
import { DEV, MINT, POOL, T0, ctx, evalAt, feedPrice, feedStats, newState, pick, thresholds } from './helpers.js'

describe('liquidity arrest', () => {
  it('raises when half the reserve leaves within 5 minutes', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000 }))
    feedPrice(state, 121, 150, () => ({ tr: 18_000 }))
    const e = pick(evalAt(state, 150), 'liquidity_arrest')
    expect(e.raise).toBe(true)
    expect(e.severity).toBeCloseTo(82, 0)
    expect(e.explanation).toBe("82% of the pool's money was pulled in 30 seconds.")
    expect(e.evidence.map((x) => x.value)).toEqual(['$18.0K', '$100.0K', '82%'])
  })

  it('raises on the top pool draining while the all-pools total has not refreshed yet', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000, r: 80_000 }))
    // Seen in recordings: `tr` lags by minutes, `r` moves with trading.
    feedPrice(state, 121, 150, () => ({ tr: 100_000, r: 8_000 }))
    const e = pick(evalAt(state, 150), 'liquidity_arrest')
    expect(e.raise).toBe(true)
    expect(e.evidence[0]?.label).toBe('Main pool liquidity now')
    expect(e.severity).toBeCloseTo(90, 0)
  })

  it('does not raise on a 30% outflow', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000 }))
    feedPrice(state, 121, 150, () => ({ tr: 70_000 }))
    const e = pick(evalAt(state, 150), 'liquidity_arrest')
    expect(e.raise).toBe(false)
    expect(e.clear).toBe(true)
  })

  it('holds between reset and alarm level (hysteresis)', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000 }))
    // 45% down: below the 50% alarm level, above the 37.5% reset level.
    feedPrice(state, 121, 150, () => ({ tr: 55_000 }))
    const e = pick(evalAt(state, 150), 'liquidity_arrest')
    expect(e.raise).toBe(false)
    expect(e.clear).toBe(false)
  })

  it('clears by itself once the fall ages out of the window', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000 }))
    feedPrice(state, 121, 500, () => ({ tr: 18_000 }))
    expect(pick(evalAt(state, 200), 'liquidity_arrest').raise).toBe(true)
    const later = pick(evalAt(state, 500), 'liquidity_arrest')
    expect(later.raise).toBe(false)
    expect(later.clear).toBe(true)
  })

  it('says nothing when the feed is stale, rather than clearing', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000 }))
    feedPrice(state, 121, 150, () => ({ tr: 18_000 }))
    const e = pick(evalAt(state, 150 + 600), 'liquidity_arrest')
    expect(e.raise).toBe(false)
    expect(e.clear).toBe(false)
  })

  it('ignores null reserve frames', () => {
    const state = newState()
    feedPrice(state, 0, 60, () => ({ tr: 100_000 }))
    state.applyPrice({ c: 'G1', n: 'solana', ta: MINT, p: 1, tr: null, r: null }, T0 + 61_000)
    expect(pick(evalAt(state, 61), 'liquidity_arrest').severity).toBe(0)
  })
})

describe('price falls', () => {
  it('crash needs both the fall and heavy selling', () => {
    const state = newState()
    feedPrice(state, 0, 100, () => ({ p: 1 }))
    feedPrice(state, 101, 160, () => ({ p: 0.5 }))
    // No flow data yet: a deep fall alone is not a crash.
    expect(pick(evalAt(state, 160), 'crash').raise).toBe(false)
    feedStats(state, 158, { bvo: 1_000, svo: 9_000 })
    const e = pick(evalAt(state, 160), 'crash')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe("Price fell 50% in 60 seconds, and 90% of the last 5 minutes' volume was selling.")
  })

  it('crash stays down when buyers are matching sellers', () => {
    const state = newState()
    feedPrice(state, 0, 100, () => ({ p: 1 }))
    feedPrice(state, 101, 160, () => ({ p: 0.5 }))
    feedStats(state, 158, { bvo: 5_000, svo: 5_000 })
    expect(pick(evalAt(state, 160), 'crash').raise).toBe(false)
    // The fall is still a haemorrhage.
    expect(pick(evalAt(state, 160), 'haemorrhage').raise).toBe(true)
  })

  it('haemorrhage at -20% in 15 minutes, drift at -10% in an hour', () => {
    const state = newState()
    feedPrice(state, 0, 600, (s) => ({ p: 1 - 0.25 * (s / 600) }))
    const evals = evalAt(state, 600)
    expect(pick(evals, 'haemorrhage').raise).toBe(true)
    expect(pick(evals, 'haemorrhage').explanation).toBe('Price is down 25% in 10 minutes.')
  })

  it('only the deepest price alarm is raised', () => {
    const state = newState()
    feedPrice(state, 0, 100, () => ({ p: 1 }))
    feedPrice(state, 101, 160, () => ({ p: 0.5 }))
    feedStats(state, 158, { bvo: 500, svo: 9_500 })
    const evals = evalAt(state, 160)
    expect(pick(evals, 'crash').raise).toBe(true)
    expect(pick(evals, 'haemorrhage').raise).toBe(false)
    expect(pick(evals, 'drift').raise).toBe(false)
  })

  it('normal volatility raises nothing', () => {
    const state = newState()
    feedPrice(state, 0, 3_600, (s) => ({ p: 1 + 0.04 * Math.sin(s / 90), tr: 100_000 + 6_000 * Math.sin(s / 200) }))
    feedStats(state, 3_590, { bvo: 5_200, svo: 4_800, by: 30, sl: 28 })
    const raised = evalAt(state, 3_600).filter((e) => e.raise)
    expect(raised).toEqual([])
  })

  it('a slow drift raises drift only', () => {
    const state = newState()
    feedPrice(state, 0, 3_000, (s) => ({ p: 1 - 0.12 * (s / 3_000) }))
    const evals = evalAt(state, 3_000)
    expect(pick(evals, 'drift').raise).toBe(true)
    expect(pick(evals, 'haemorrhage').raise).toBe(false)
  })
})

describe('sell pressure', () => {
  it('raises on lopsided volume with a crowd of sellers', () => {
    const state = newState()
    feedStats(state, 10, {}, { bvo: 2_000, svo: 8_000, by: 5, sl: 14 })
    const e = pick(evalAt(state, 12), 'sell_pressure')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe('Selling is 4.0x buying over 15 minutes: 14 sellers against 5 buyers.')
  })

  it('says so plainly when nobody bought at all', () => {
    const state = newState()
    feedStats(state, 10, {}, { bvo: 0, svo: 8_000, by: 0, sl: 6 })
    const e = pick(evalAt(state, 12), 'sell_pressure')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe("All of the last 15 minutes' volume was selling: 6 sellers, no buyers.")
  })

  it('a few small sells in a deep, quiet pool are not pressure', () => {
    // Seen live on JTO: 4 sellers, no buyers, a few hundred dollars against a $464K pool.
    const state = newState()
    feedPrice(state, 0, 12, () => ({ tr: 464_000, r: 464_000 }))
    feedStats(state, 10, {}, { bvo: 0, svo: 300, by: 0, sl: 4 })
    expect(pick(evalAt(state, 12), 'sell_pressure').raise).toBe(false)
    feedStats(state, 11, {}, { bvo: 0, svo: 5_000, by: 0, sl: 4 })
    expect(pick(evalAt(state, 12), 'sell_pressure').raise).toBe(true)
  })

  it('one whale selling is not a crowd', () => {
    const state = newState()
    feedStats(state, 10, {}, { bvo: 2_000, svo: 80_000, by: 6, sl: 2 })
    expect(pick(evalAt(state, 12), 'sell_pressure').raise).toBe(false)
  })

  it('flips buys and sells when our token is the quote side of the pool', () => {
    const state = newState({ tokenIsBase: false })
    // On the wire: lots of base-token buying, which is selling of ours.
    feedStats(state, 10, {}, { bvo: 8_000, svo: 2_000, by: 14, sl: 5 })
    expect(pick(evalAt(state, 12), 'sell_pressure').raise).toBe(true)
  })
})

describe('insider dump', () => {
  const sell = (wallet: string, tokens: number, sec: number, tx: string) => ({
    c: 'G2' as const,
    n: 'solana',
    pa: POOL,
    ty: 's' as const,
    txf: wallet,
    to: tokens,
    vo: tokens * 0.001,
    tx,
    t: T0 + sec * 1_000,
  })

  const withDev = () => {
    const state = newState()
    state.applyInfo(
      { address: MINT, symbol: 'TEST', name: null, imageUrl: null, mintAuthority: 'no', freezeAuthority: 'no', honeypot: null, gtScore: 60, holderCount: 100, top10Pct: 30, developerAddress: DEV, developerHoldingPct: 8, launchpadCompleted: null },
      T0,
    )
    return state
  }

  it('raises when the developer sells 2% of supply in one trade', () => {
    const state = withDev()
    state.applyTrade(sell(DEV, 31_000_000, 20, 'tx1'), T0 + 20_000)
    const e = pick(evalAt(state, 21), 'insider_dump')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe('The developer wallet sold 3.1% of the supply in one trade.')
  })

  it('raises on many small insider sells adding up to 5% in 10 minutes', () => {
    const state = withDev()
    for (let i = 0; i < 6; i++) state.applyTrade(sell(DEV, 9_000_000, 20 + i * 30, `tx${i}`), T0 + (20 + i * 30) * 1_000)
    const e = pick(evalAt(state, 200), 'insider_dump')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe('The developer wallet sold 5.4% of the supply in 10 minutes.')
  })

  it('ignores sells by wallets that are not insiders', () => {
    const state = withDev()
    state.applyTrade(sell('SomeoneElse', 90_000_000, 20, 'tx1'), T0 + 20_000)
    expect(pick(evalAt(state, 21), 'insider_dump').raise).toBe(false)
  })

  it('ignores insider buys', () => {
    const state = withDev()
    state.applyTrade({ ...sell(DEV, 90_000_000, 20, 'tx1'), ty: 'b' }, T0 + 20_000)
    expect(pick(evalAt(state, 21), 'insider_dump').raise).toBe(false)
  })

  it('counts a transaction once even if the stream repeats it', () => {
    const state = withDev()
    state.applyTrade(sell(DEV, 15_000_000, 20, 'same'), T0 + 20_000)
    state.applyTrade(sell(DEV, 15_000_000, 20, 'same'), T0 + 21_000)
    expect(pick(evalAt(state, 22), 'insider_dump').raise).toBe(false)
  })

  it('ignores the stale last-trade frame sent on subscribe', () => {
    const state = withDev()
    state.applyTrade(sell(DEV, 90_000_000, -7_200, 'old'), T0 + 5_000)
    expect(pick(evalAt(state, 6), 'insider_dump').raise).toBe(false)
  })

  it('clears once the sells age out of the 10 minute window', () => {
    const state = withDev()
    state.applyTrade(sell(DEV, 31_000_000, 20, 'tx1'), T0 + 20_000)
    const e = pick(evalAt(state, 20 + 601), 'insider_dump')
    expect(e.raise).toBe(false)
    expect(e.clear).toBe(true)
  })

  it('watches the top holders but not the pool or labelled venues', () => {
    const state = withDev()
    state.applyHolders(
      [
        { rank: 1, address: POOL, label: null, pct: 40 },
        { rank: 2, address: 'Cex', label: 'Binance 2', pct: 9 },
        { rank: 3, address: 'Whale1', label: null, pct: 6 },
        { rank: 4, address: 'Whale2', label: 'Wallet 3', pct: 4 },
      ],
      T0,
    )
    expect([...state.insiders.keys()].sort()).toEqual([DEV, 'Whale1', 'Whale2'].sort())
    expect(state.top10.last()?.v).toBe(10)
  })
})

describe('security change', () => {
  const info = (over: Record<string, unknown> = {}) => ({
    address: MINT, symbol: 'TEST', name: null, imageUrl: null, mintAuthority: 'no', freezeAuthority: 'no', honeypot: null as boolean | null,
    gtScore: 70, holderCount: 100, top10Pct: 30, developerAddress: null, developerHoldingPct: null, launchpadCompleted: null, ...over,
  })

  it('raises when mint authority comes back', () => {
    const state = newState()
    state.applyInfo(info(), T0)
    state.applyInfo(info({ mintAuthority: 'yes' }), T0 + 300_000)
    const e = pick(evalAt(state, 301), 'security_change')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe('Someone can now mint new tokens.')
  })

  it('raises when the GT score falls 20 points', () => {
    const state = newState()
    state.applyInfo(info(), T0)
    state.applyInfo(info({ gtScore: 45 }), T0 + 300_000)
    expect(pick(evalAt(state, 301), 'security_change').explanation).toBe('Its GeckoTerminal score fell 25 points.')
  })

  it('does not alarm on risk that was already there at admission', () => {
    const state = newState()
    state.applyInfo(info({ mintAuthority: 'yes', honeypot: true }), T0)
    state.applyInfo(info({ mintAuthority: 'yes', honeypot: true }), T0 + 300_000)
    expect(pick(evalAt(state, 301), 'security_change').raise).toBe(false)
  })
})

describe('concentration, exit and leads', () => {
  it('concentration raises when the top 10 gain 10 points in an hour', () => {
    const state = newState()
    state.top10.push(T0, 30)
    state.top10.push(T0 + 1_800_000, 42)
    const e = pick(evalAt(state, 1_801), 'concentration_rising')
    expect(e.raise).toBe(true)
    expect(e.explanation).toBe('The top 10 wallets went from 30% to 42% of the supply in 30 min.')
  })

  it("can't exit raises when the position is over 5% of the top pool", () => {
    const state = newState()
    feedPrice(state, 0, 10, () => ({ r: 20_000 }))
    expect(pick(evalAt(state, 10, thresholds(), ctx({ positionUsd: 1_500 })), 'cant_exit').raise).toBe(true)
    expect(pick(evalAt(state, 10, thresholds(), ctx({ positionUsd: 500 })), 'cant_exit').raise).toBe(false)
    expect(pick(evalAt(state, 10, thresholds(), ctx({ positionUsd: null })), 'cant_exit').raise).toBe(false)
    // A position not read yet neither raises nor clears: an alarm already up must not drop and come back.
    expect(pick(evalAt(state, 10, thresholds(), ctx({ positionUsd: null })), 'cant_exit').clear).toBe(false)
    expect(pick(evalAt(state, 10, thresholds(), ctx({ positionUsd: 0 })), 'cant_exit').clear).toBe(true)
  })

  it('leads off after 3 minutes of silence, and when the socket is down', () => {
    const state = newState()
    feedPrice(state, 0, 10, () => ({}))
    expect(pick(evalAt(state, 100), 'leads_off').raise).toBe(false)
    expect(pick(evalAt(state, 10 + 181), 'leads_off').raise).toBe(true)
    expect(pick(evalAt(state, 70, thresholds(), ctx({ socketDownSince: T0 + 20_000 })), 'leads_off').raise).toBe(true)
    // A reconnect blip is not an alarm.
    expect(pick(evalAt(state, 30, thresholds(), ctx({ socketDownSince: T0 + 20_000 })), 'leads_off').raise).toBe(false)
  })

  it('a disabled alarm never raises', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ tr: 100_000 }))
    feedPrice(state, 121, 150, () => ({ tr: 1_000 }))
    const t = thresholds()
    t.liquidity_arrest.enabled = false
    expect(pick(evalAt(state, 150, t), 'liquidity_arrest').raise).toBe(false)
  })
})
