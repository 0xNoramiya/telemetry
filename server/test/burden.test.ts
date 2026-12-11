import { describe, expect, it } from 'vitest'
import { AlarmLog } from '../src/alarms/log.js'
import { ALARM_META, DEFAULT_THRESHOLDS, type Alarm, type AlarmKind, type DataLabel } from '../src/protocol.js'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 10, 12)
const WALLET = 'wallet-a'

let seq = 0
const alarm = (kind: AlarmKind, hoursAgo: number, over: Partial<Alarm> = {}, label: DataLabel = 'LIVE'): Alarm => ({
  id: `a${seq++}`,
  bedId: 'bed1',
  mint: 'mint1',
  symbol: 'TKN',
  kind,
  priority: ALARM_META[kind].priority,
  soundAs: ALARM_META[kind].priority,
  label,
  phase: 'ended',
  title: ALARM_META[kind].title,
  explanation: '',
  evidence: [],
  raisedAt: NOW - hoursAgo * HOUR,
  conditionClearedAt: null,
  acknowledgedAt: null,
  silencedUntil: null,
  escalatedAt: null,
  endedAt: NOW - hoursAgo * HOUR + 60_000,
  exitedAt: null,
  recordedAt: null,
  ...over,
})

const thresholds = new Map([['bed1', structuredClone(DEFAULT_THRESHOLDS)]])

function logWith(alarms: Alarm[]) {
  const log = new AlarmLog(null)
  for (const a of alarms) log.record(WALLET, a, a.raisedAt)
  return log
}

describe('alarm burden report', () => {
  it('counts alarms, acknowledgements and exits', () => {
    const log = logWith([
      alarm('haemorrhage', 30, { acknowledgedAt: NOW - 30 * HOUR + 5_000 }),
      alarm('haemorrhage', 20, { acknowledgedAt: NOW - 20 * HOUR + 5_000, exitedAt: NOW - 20 * HOUR + 60_000 }),
      alarm('drift', 10),
      alarm('drift', 5),
    ])
    const report = log.burden(WALLET, NOW, thresholds)
    expect(report.totals).toMatchObject({ alarms: 4, acknowledgedPct: 50, actionablePct: 25 })
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]!.byKind.haemorrhage).toEqual({ alarms: 2, acknowledged: 2, actionable: 1 })
  })

  it('suggests loosening an alarm that fired often and was never acted on', () => {
    const log = logWith([alarm('drift', 40), alarm('drift', 30), alarm('drift', 20), alarm('drift', 10)])
    const suggestion = log.burden(WALLET, NOW, thresholds).rows[0]!.suggestion
    expect(suggestion).toMatchObject({ kind: 'drift', level: 15 })
    expect(suggestion!.text).toBe('Drift fired 4 times and you never acted on it. Raise it from 10% to 15%?')
  })

  it('never suggests loosening a HIGH alarm, however noisy', () => {
    const log = logWith(Array.from({ length: 8 }, (_, i) => alarm('crash', 40 - i)))
    expect(log.burden(WALLET, NOW, thresholds).rows[0]!.suggestion).toBeNull()
  })

  it('makes no suggestion for an alarm the user acted on even once', () => {
    const log = logWith([
      alarm('drift', 40),
      alarm('drift', 30),
      alarm('drift', 20),
      alarm('drift', 10, { exitedAt: NOW - 10 * HOUR + 120_000 }),
    ])
    expect(log.burden(WALLET, NOW, thresholds).rows[0]!.suggestion).toBeNull()
  })

  it('leaves drills out, because they test the phone and not the token', () => {
    const log = logWith([alarm('liquidity_arrest', 2, {}, 'DRILL'), alarm('drift', 1)])
    expect(log.burden(WALLET, NOW, thresholds).totals.alarms).toBe(1)
  })

  it('reports crossings the delay kept quiet', () => {
    const log = logWith([alarm('drift', 1)])
    for (let i = 0; i < 3; i++) log.recordFiltered(WALLET, { bedId: 'bed1', mint: 'mint1', symbol: 'TKN', kind: 'haemorrhage' }, NOW - HOUR)
    const report = log.burden(WALLET, NOW, thresholds)
    expect(report.totals.filteredByDelay).toBe(3)
    expect(report.rows[0]!.filteredByDelay).toBe(3)
  })

  it('marks alarms raised shortly before an exit as acted on', () => {
    const recent = alarm('haemorrhage', 0.05)
    const old = alarm('drift', 5)
    const log = logWith([recent, old])
    log.markExit(WALLET, 'mint1', NOW)
    const history = log.history(WALLET)
    expect(history.find((a) => a.id === recent.id)!.exitedAt).toBe(NOW)
    expect(history.find((a) => a.id === old.id)!.exitedAt).toBeNull()
  })

  it('keeps one wallet’s alarms out of another’s report', () => {
    const log = logWith([alarm('drift', 1)])
    expect(log.burden('wallet-b', NOW, thresholds).totals.alarms).toBe(0)
  })
})
