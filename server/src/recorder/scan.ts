import { AlarmMachine } from '../alarms/machine.js'
import { DEFAULT_THRESHOLDS, type Alarm, type Thresholds } from '../protocol.js'
import { evaluateConditions } from '../vitals/conditions.js'
import { TokenState } from '../vitals/token-state.js'
import type { Clip } from './clip.js'
import { applyClipLine } from './replay.js'

export interface ScanResult {
  symbol: string
  mint: string
  startRt: number
  minutes: number
  messages: number
  peakReserve: number
  lastReserve: number | null
  peakPrice: number
  lastPrice: number | null
  raised: { atSec: number; alarm: Alarm }[]
  filteredByDelay: number
}

/**
 * Run a recorded clip through the engine at recording speed, second by
 * second, and report what would have alarmed. This is the same code path as
 * a live bed, which is the point: recordings are the test fixtures.
 */
export function scanClip(clip: Clip, thresholds: Thresholds = DEFAULT_THRESHOLDS): ScanResult {
  const pool = clip.summary.monitorPool ?? clip.summary.topPool
  const state = new TokenState({
    mint: clip.summary.address,
    symbol: clip.summary.symbol ?? '?',
    supply: clip.summary.supply,
    pool: pool?.address ?? null,
    tokenIsBase: pool?.baseToken ? pool.baseToken === clip.summary.address : true,
  })
  const t: Thresholds = structuredClone(thresholds)
  // Quiet stretches in a recording are just quiet: the recorder had no lead checks.
  t.leads_off.enabled = false
  const machine = new AlarmMachine({ bedId: 'scan', mint: state.meta.mint, symbol: state.meta.symbol, label: 'REPLAY', recordedAt: clip.startRt, rapidResponse: false })

  const raised: ScanResult['raised'] = []
  let index = 0
  let peakReserve = 0
  let peakPrice = 0
  const same = (rt: number) => rt
  for (let now = clip.startRt; now <= clip.endRt + 30_000; now += 1_000) {
    while (index < clip.lines.length && clip.lines[index]!.rt <= now) {
      const line = clip.lines[index++]!
      applyClipLine(state, line, line.rt, same)
    }
    peakReserve = Math.max(peakReserve, state.reserveTotal.last()?.v ?? 0)
    peakPrice = Math.max(peakPrice, state.price.last()?.v ?? 0)
    const evals = evaluateConditions(state, t, { positionUsd: null, socketDownSince: null }, now)
    for (const event of machine.step(evals, t, now)) {
      if (event.event === 'raised') raised.push({ atSec: Math.round((now - clip.startRt) / 1_000), alarm: structuredClone(event.alarm) })
    }
  }

  return {
    symbol: state.meta.symbol,
    mint: state.meta.mint,
    startRt: clip.startRt,
    minutes: Math.round((clip.endRt - clip.startRt) / 6_000) / 10,
    messages: clip.lines.filter((l) => 'm' in l).length,
    peakReserve,
    lastReserve: state.reserveTotal.last()?.v ?? null,
    peakPrice,
    lastPrice: state.price.last()?.v ?? null,
    raised,
    filteredByDelay: Object.values(machine.filteredByDelay).reduce((a, b) => a + (b ?? 0), 0),
  }
}
