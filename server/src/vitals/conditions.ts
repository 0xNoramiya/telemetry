import {
  ALARM_META,
  CRASH_SELL_SHARE,
  HYSTERESIS,
  INSIDER_CUMULATIVE_MULTIPLE,
  SELL_PRESSURE_MIN_POOL_SHARE,
  SELL_PRESSURE_SELLER_MULTIPLE,
  SOURCE,
  type AlarmKind,
  type Evidence,
  type Thresholds,
} from '../protocol.js'
import { fmtAgo, fmtPct, fmtUsd } from './format.js'
import type { Series } from './series.js'
import type { TokenState } from './token-state.js'

export interface ConditionEval {
  kind: AlarmKind
  /** The condition is at or past its alarm level. */
  raise: boolean
  /**
   * The condition has recovered past its reset level. False while the value
   * sits between reset and alarm level, and false when the data is too stale
   * to say: in both cases an alarm that is already up stays up.
   */
  clear: boolean
  /** Bigger is worse. Compared across time to decide escalation. */
  severity: number
  explanation: string
  evidence: Evidence[]
}

export interface EvalContext {
  /** USD value of the user's position, when there is one. */
  positionUsd: number | null
  /** Unix ms the upstream socket went down, or null when it is up. */
  socketDownSince: number | null
  /** Evidence source for stream numbers: LIVE feeds, or the replay/drill label. */
  sources?: { g1: string; g5: string; g2: string }
}

/** A condition that is switched off or has nothing to say. */
const quiet = (kind: AlarmKind): ConditionEval => ({ kind, raise: false, clear: true, severity: 0, explanation: '', evidence: [] })
/** Not enough fresh data to decide either way: hold whatever state the alarm is in. */
const unknown = (kind: AlarmKind): ConditionEval => ({ kind, raise: false, clear: false, severity: 0, explanation: '', evidence: [] })

const STALE_FLOW_MS = 3 * 60_000
/** Socket hiccups shorter than this are a reconnect, not an alarm. */
const SOCKET_GRACE_MS = 45_000

interface Fall {
  pct: number
  peak: number
  peakAt: number
  now: number
  nowAt: number
}

/** Fall from the highest point in the window to the latest sample, as a percent of the peak. */
function fallFromPeak(series: Series, now: number, windowSec: number): Fall | null {
  const windowMs = windowSec * 1_000
  const last = series.last()
  // A stale last sample would make an old fall look current.
  if (!last || now - last.t > windowMs) return null
  const peak = series.max(now, windowMs)
  if (!peak || peak.v <= 0) return null
  return { pct: ((peak.v - last.v) / peak.v) * 100, peak: peak.v, peakAt: peak.t, now: last.v, nowAt: last.t }
}

const span = (fall: Fall) => {
  const sec = Math.max(1, Math.round((fall.nowAt - fall.peakAt) / 1_000))
  if (sec < 90) return `${sec} seconds`
  return `${Math.round(sec / 60)} minutes`
}

/**
 * Every alarm condition, evaluated against one token's state.
 *
 * Pure: same state, thresholds and clock give the same answer, which is what
 * lets recorded streams act as test fixtures.
 */
export function evaluateConditions(state: TokenState, thresholds: Thresholds, ctx: EvalContext, now: number): ConditionEval[] {
  state.prune(now)
  const src = ctx.sources ?? { g1: SOURCE.g1, g5: SOURCE.g5, g2: SOURCE.g2 }
  const out = new Map<AlarmKind, ConditionEval>()
  const set = (e: ConditionEval) => out.set(e.kind, e)
  const on = (kind: AlarmKind) => thresholds[kind].enabled
  const reset = (kind: AlarmKind) => thresholds[kind].level * HYSTERESIS

  // Liquidity arrest: money leaving the pool, whoever took it.
  // G1 carries two reserve figures. The all-pools total only refreshes every few
  // minutes on the stream; the top pool's refreshes with trading. Watch both and
  // alarm on whichever shows the fall first.
  if (!on('liquidity_arrest')) set(quiet('liquidity_arrest'))
  else {
    const windowSec = ALARM_META.liquidity_arrest.windowSec!
    const top = fallFromPeak(state.reserveTop, now, windowSec)
    const total = fallFromPeak(state.reserveTotal, now, windowSec)
    const fall = top && total ? (top.pct >= total.pct ? top : total) : (top ?? total)
    if (!fall) set(unknown('liquidity_arrest'))
    else {
      const which = fall === top ? 'Main pool liquidity' : 'Liquidity, all pools'
      set({
        kind: 'liquidity_arrest',
        raise: fall.pct >= thresholds.liquidity_arrest.level,
        clear: fall.pct < reset('liquidity_arrest'),
        severity: fall.pct,
        explanation: `${fmtPct(fall.pct)} of the pool's money was pulled in ${span(fall)}.`,
        evidence: [
          { label: `${which} now`, value: fmtUsd(fall.now), source: src.g1, at: fall.nowAt },
          { label: `${which} before`, value: fmtUsd(fall.peak), source: src.g1, at: fall.peakAt },
          { label: 'Lost', value: fmtPct(fall.pct), source: src.g1, at: fall.nowAt },
        ],
      })
    }
  }

  // Price falls, three depths over three windows.
  const priceFall = (kind: 'crash' | 'haemorrhage' | 'drift') => fallFromPeak(state.price, now, ALARM_META[kind].windowSec!)
  const priceEvidence = (fall: Fall): Evidence[] => [
    { label: 'Price now', value: fmtUsd(fall.now), source: src.g1, at: fall.nowAt },
    { label: 'Price before', value: fmtUsd(fall.peak), source: src.g1, at: fall.peakAt },
    { label: 'Fall', value: fmtPct(fall.pct), source: src.g1, at: fall.nowAt },
  ]

  if (!on('crash')) set(quiet('crash'))
  else {
    const fall = priceFall('crash')
    const flow = state.flow5m && now - state.flow5m.at <= STALE_FLOW_MS ? state.flow5m : null
    if (!fall) set(unknown('crash'))
    else {
      const volume = flow ? flow.value.buyUsd + flow.value.sellUsd : 0
      const sellShare = flow && volume > 0 ? flow.value.sellUsd / volume : null
      const deep = fall.pct >= thresholds.crash.level
      set({
        kind: 'crash',
        // Without flow we cannot tell a crash from a thin-pool wick. Haemorrhage still covers the price.
        raise: deep && sellShare !== null && sellShare >= CRASH_SELL_SHARE,
        clear: fall.pct < reset('crash') || (sellShare !== null && sellShare < CRASH_SELL_SHARE * HYSTERESIS),
        severity: fall.pct,
        explanation: `Price fell ${fmtPct(fall.pct)} in ${span(fall)}${sellShare === null ? '' : `, and ${fmtPct(sellShare * 100)} of the last 5 minutes' volume was selling`}.`,
        evidence: [
          ...priceEvidence(fall),
          ...(flow && sellShare !== null
            ? [{ label: 'Sell share, 5 min', value: fmtPct(sellShare * 100), source: src.g5, at: flow.at }]
            : []),
        ],
      })
    }
  }

  for (const kind of ['haemorrhage', 'drift'] as const) {
    if (!on(kind)) {
      set(quiet(kind))
      continue
    }
    const fall = priceFall(kind)
    if (!fall) {
      set(unknown(kind))
      continue
    }
    set({
      kind,
      raise: fall.pct >= thresholds[kind].level,
      clear: fall.pct < reset(kind),
      severity: fall.pct,
      explanation: `Price is down ${fmtPct(fall.pct)} in ${span(fall)}.`,
      evidence: priceEvidence(fall),
    })
  }

  // Sell pressure: lopsided volume and a crowd at the exit.
  if (!on('sell_pressure')) set(quiet('sell_pressure'))
  else {
    const flow = state.flow15m && now - state.flow15m.at <= STALE_FLOW_MS ? state.flow15m : null
    if (!flow) set(state.flow15m ? quiet('sell_pressure') : unknown('sell_pressure'))
    else {
      const f = flow.value
      const ratio = f.buyUsd > 0 ? f.sellUsd / f.buyUsd : f.sellUsd > 0 ? Number.POSITIVE_INFINITY : 0
      const crowd = f.sellers >= SELL_PRESSURE_SELLER_MULTIPLE * f.buyers && f.sellers >= 3
      const pool = state.reserveTop.last()
      // Measured against the pool it lands on. With no reading of the pool, the benefit of the doubt goes to the alarm.
      const material = !pool || pool.v <= 0 || f.sellUsd >= pool.v * SELL_PRESSURE_MIN_POOL_SHARE
      set({
        kind: 'sell_pressure',
        raise: ratio >= thresholds.sell_pressure.level && crowd && material,
        clear:
          ratio < reset('sell_pressure') ||
          f.sellers < f.buyers * SELL_PRESSURE_SELLER_MULTIPLE * HYSTERESIS ||
          (!!pool && pool.v > 0 && f.sellUsd < pool.v * SELL_PRESSURE_MIN_POOL_SHARE * HYSTERESIS),
        severity: Number.isFinite(ratio) ? ratio : 1_000,
        explanation: Number.isFinite(ratio)
          ? `Selling is ${ratio.toFixed(1)}x buying over 15 minutes: ${f.sellers} sellers against ${f.buyers} buyers.`
          : `All of the last 15 minutes' volume was selling: ${f.sellers} sellers, no buyers.`,
        evidence: [
          { label: 'Sold, 15 min', value: fmtUsd(f.sellUsd), source: src.g5, at: flow.at },
          { label: 'Bought, 15 min', value: fmtUsd(f.buyUsd), source: src.g5, at: flow.at },
          { label: 'Sellers / buyers', value: `${f.sellers} / ${f.buyers}`, source: src.g5, at: flow.at },
        ],
      })
    }
  }

  // Insider dump: a watched wallet selling a meaningful slice of supply.
  if (!on('insider_dump')) set(quiet('insider_dump'))
  else {
    const sells = state.insiderSells
    const level = thresholds.insider_dump.level
    if (sells.length === 0) set(quiet('insider_dump'))
    else {
      const biggest = sells.reduce((a, b) => (b.pctOfSupply > a.pctOfSupply ? b : a))
      const total = sells.reduce((sum, s) => sum + s.pctOfSupply, 0)
      const wallets = new Set(sells.map((s) => s.wallet)).size
      const single = biggest.pctOfSupply >= level
      const cumulative = total >= level * INSIDER_CUMULATIVE_MULTIPLE
      const role = biggest.role.charAt(0).toUpperCase() + biggest.role.slice(1)
      set({
        kind: 'insider_dump',
        raise: single || cumulative,
        clear: biggest.pctOfSupply < level * HYSTERESIS && total < level * INSIDER_CUMULATIVE_MULTIPLE * HYSTERESIS,
        severity: Math.max(biggest.pctOfSupply, total / INSIDER_CUMULATIVE_MULTIPLE),
        explanation: single
          ? `${role} sold ${fmtPct(biggest.pctOfSupply)} of the supply in one trade.`
          : `${wallets === 1 ? role : `${wallets} insider wallets`} sold ${fmtPct(total)} of the supply in 10 minutes.`,
        evidence: [
          { label: 'Largest insider sell', value: `${fmtPct(biggest.pctOfSupply)} of supply`, source: src.g2, at: biggest.t },
          { label: 'Insider sells, 10 min', value: `${fmtPct(total)} of supply`, source: src.g2, at: sells[sells.length - 1]!.t },
          { label: 'Wallet', value: `${biggest.wallet.slice(0, 4)}…${biggest.wallet.slice(-4)} (${biggest.role})`, source: SOURCE.holders, at: biggest.t },
          ...(biggest.usd === null ? [] : [{ label: 'Value sold', value: fmtUsd(biggest.usd), source: src.g2, at: biggest.t }]),
        ],
      })
    }
  }

  // Security change: the contract's risk profile moved since we admitted it.
  if (!on('security_change')) set(quiet('security_change'))
  else if (!state.security || !state.securityBaseline) set(unknown('security_change'))
  else {
    const was = state.securityBaseline
    const is = state.security.value
    const at = state.security.at
    const changes: string[] = []
    const evidence: Evidence[] = []
    const armed = (v: string | null) => v !== null && v !== 'no'
    if (!armed(was.mintAuthority) && armed(is.mintAuthority)) {
      changes.push('someone can now mint new tokens')
      evidence.push({ label: 'Mint authority', value: `${was.mintAuthority ?? 'unknown'} → ${is.mintAuthority}`, source: SOURCE.info, at })
    }
    if (!armed(was.freezeAuthority) && armed(is.freezeAuthority)) {
      changes.push('someone can now freeze your tokens')
      evidence.push({ label: 'Freeze authority', value: `${was.freezeAuthority ?? 'unknown'} → ${is.freezeAuthority}`, source: SOURCE.info, at })
    }
    if (was.honeypot !== true && is.honeypot === true) {
      changes.push('it is now flagged as a honeypot')
      evidence.push({ label: 'Honeypot', value: 'flagged', source: SOURCE.info, at })
    }
    const scoreFall = was.gtScore !== null && is.gtScore !== null ? was.gtScore - is.gtScore : 0
    if (scoreFall >= thresholds.security_change.level) {
      changes.push(`its GeckoTerminal score fell ${scoreFall.toFixed(0)} points`)
      evidence.push({ label: 'GT score', value: `${was.gtScore!.toFixed(0)} → ${is.gtScore!.toFixed(0)}`, source: SOURCE.info, at })
    }
    const sentence = changes.join(', and ')
    set({
      kind: 'security_change',
      raise: changes.length > 0,
      clear: changes.length === 0 && scoreFall < reset('security_change'),
      severity: changes.length * 100 + Math.max(0, scoreFall),
      explanation: changes.length > 0 ? `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.` : '',
      evidence,
    })
  }

  // Concentration rising: supply gathering in fewer hands.
  if (!on('concentration_rising')) set(quiet('concentration_rising'))
  else {
    const windowMs = ALARM_META.concentration_rising.windowSec! * 1_000
    const last = state.top10.last()
    const low = state.top10.min(now, windowMs)
    if (!last || !low || now - last.t > windowMs) set(unknown('concentration_rising'))
    else {
      const rise = last.v - low.v
      set({
        kind: 'concentration_rising',
        raise: rise >= thresholds.concentration_rising.level,
        clear: rise < reset('concentration_rising'),
        severity: rise,
        explanation: `The top 10 wallets went from ${fmtPct(low.v)} to ${fmtPct(last.v)} of the supply in ${fmtAgo(last.t - low.t)}.`,
        evidence: [
          { label: 'Top 10 share now', value: fmtPct(last.v), source: SOURCE.holders, at: last.t },
          { label: 'Top 10 share before', value: fmtPct(low.v), source: SOURCE.holders, at: low.t },
        ],
      })
    }
  }

  // Can't exit cleanly: your position is big next to the pool you would sell into.
  if (!on('cant_exit')) set(quiet('cant_exit'))
  else {
    const reserve = state.reserveTop.last()
    // Not knowing the position yet (the wallet is still being read) is not the same as holding nothing.
    if (ctx.positionUsd === null || !reserve) set(unknown('cant_exit'))
    else if (ctx.positionUsd <= 0) set(quiet('cant_exit'))
    else {
      const share = reserve.v > 0 ? (ctx.positionUsd / reserve.v) * 100 : 100
      set({
        kind: 'cant_exit',
        raise: share > thresholds.cant_exit.level,
        clear: share < reset('cant_exit'),
        severity: share,
        explanation:
          share >= 100
            ? `Your ${fmtUsd(ctx.positionUsd)} position is bigger than the main pool, which holds ${fmtUsd(reserve.v)}. It cannot be sold there in one go.`
            : `Your ${fmtUsd(ctx.positionUsd)} position is ${fmtPct(share)} of the main pool. Selling it all at once would move the price.`,
        evidence: [
          { label: 'Your position', value: fmtUsd(ctx.positionUsd), source: SOURCE.rpc, at: now },
          { label: 'Main pool liquidity', value: fmtUsd(reserve.v), source: src.g1, at: reserve.t },
        ],
      })
    }
  }

  // Leads off: we have stopped hearing about this token. A technical alarm, not a market one.
  if (!on('leads_off')) set(quiet('leads_off'))
  else {
    const limitMs = thresholds.leads_off.level * 60_000
    const silentFor = state.lastDataAt === null ? null : now - state.lastDataAt
    const socketDownFor = ctx.socketDownSince === null ? 0 : now - ctx.socketDownSince
    const silent = silentFor !== null && silentFor > limitMs
    const socketDown = socketDownFor > SOCKET_GRACE_MS
    set({
      kind: 'leads_off',
      raise: silent || socketDown,
      clear: !silent && !socketDown,
      severity: Math.max(silentFor ?? 0, socketDownFor) / 60_000,
      explanation: socketDown
        ? `The data stream has been down for ${fmtAgo(socketDownFor)}. Alarms for this token cannot fire until it is back.`
        : `No data for this token for ${fmtAgo(silentFor ?? 0)}. Alarms cannot fire until it is back.`,
      evidence: [
        { label: 'Last data', value: state.lastDataAt === null ? 'never' : `${fmtAgo(silentFor ?? 0)} ago`, source: 'stream health', at: state.lastDataAt },
        { label: 'Stream', value: ctx.socketDownSince === null ? 'connected' : 'disconnected', source: 'stream health', at: ctx.socketDownSince },
      ],
    })
  }

  // One alarm per parameter. When a deeper price alarm is up, the shallower
  // ones describe the same fall and would only add noise.
  const supersede = (winner: AlarmKind, losers: AlarmKind[]) => {
    if (!out.get(winner)?.raise) return
    for (const loser of losers) {
      const e = out.get(loser)
      if (e) out.set(loser, { ...e, raise: false, clear: true })
    }
  }
  supersede('crash', ['haemorrhage', 'drift'])
  supersede('haemorrhage', ['drift'])

  return [...out.values()]
}
