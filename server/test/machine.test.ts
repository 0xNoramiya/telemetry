import { describe, expect, it } from 'vitest'
import { AlarmMachine, type BedIdentity } from '../src/alarms/machine.js'
import { ESCALATE_AFTER_MS, SILENCE_MS, type AlarmKind } from '../src/protocol.js'
import type { ConditionEval } from '../src/vitals/conditions.js'
import { T0, thresholds } from './helpers.js'

const bed = (over: Partial<BedIdentity> = {}): BedIdentity => ({ bedId: 'bed1', mint: 'Mint', symbol: 'TEST', label: 'LIVE', recordedAt: null, rapidResponse: false, ...over })

const cond = (kind: AlarmKind, state: 'raise' | 'hold' | 'clear', severity = 50): ConditionEval => ({
  kind,
  raise: state === 'raise',
  clear: state === 'clear',
  severity,
  explanation: `${kind} at ${severity}`,
  evidence: [],
})

/** Step the machine once a second with the same evaluation, collecting event names. */
function run(machine: AlarmMachine, e: ConditionEval, fromSec: number, toSec: number, t = thresholds()) {
  const events: string[] = []
  for (let s = fromSec; s <= toSec; s++) for (const ev of machine.step([e], t, T0 + s * 1_000)) events.push(`${ev.event}@${s}`)
  return events
}

describe('alarm delay', () => {
  it('raises only after the condition has held for the delay', () => {
    const m = new AlarmMachine(bed())
    expect(run(m, cond('liquidity_arrest', 'raise'), 0, 14)).toEqual([])
    expect(run(m, cond('liquidity_arrest', 'raise'), 15, 15)).toEqual(['raised@15'])
  })

  it('a crossing that does not outlast the delay never alarms, and is counted', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 10)
    expect(run(m, cond('liquidity_arrest', 'hold'), 11, 11)).toEqual([])
    expect(run(m, cond('liquidity_arrest', 'raise'), 12, 20)).toEqual([])
    expect(m.filteredByDelay.liquidity_arrest).toBe(1)
    expect(m.current()).toEqual([])
  })

  it('a zero delay raises at once', () => {
    const m = new AlarmMachine(bed())
    expect(run(m, cond('insider_dump', 'raise'), 0, 0)).toEqual(['raised@0'])
  })
})

describe('hysteresis and latching', () => {
  it('a non-latching alarm stays up in the hysteresis band and ends when cleared', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('haemorrhage', 'raise'), 0, 30)
    expect(m.current()).toHaveLength(1)
    expect(run(m, cond('haemorrhage', 'hold'), 31, 90)).toEqual([])
    expect(m.current()[0]?.phase).toBe('active')
    expect(run(m, cond('haemorrhage', 'clear'), 91, 91)).toEqual(['ended@91'])
    expect(m.current()).toEqual([])
  })

  it('a HIGH alarm latches: it stays on screen after the condition clears', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 15)
    expect(run(m, cond('liquidity_arrest', 'clear'), 16, 16)).toEqual(['cleared@16'])
    const [alarm] = m.current()
    expect(alarm?.phase).toBe('latched')
    expect(alarm?.conditionClearedAt).toBe(T0 + 16_000)
    // Still there a long time later.
    expect(run(m, cond('liquidity_arrest', 'clear'), 17, 600)).toEqual([])
    expect(m.current()).toHaveLength(1)
  })

  it('acknowledging a latched alarm ends it', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 15)
    run(m, cond('liquidity_arrest', 'clear'), 16, 16)
    const id = m.current()[0]!.id
    expect(m.acknowledge(id, T0 + 20_000).map((e) => e.event)).toEqual(['acknowledged', 'ended'])
    expect(m.current()).toEqual([])
  })

  it('a latched alarm sounds again if the condition comes back', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 15)
    run(m, cond('liquidity_arrest', 'clear'), 16, 16)
    expect(run(m, cond('liquidity_arrest', 'raise'), 17, 17)).toEqual(['reminder@17'])
    expect(m.current()[0]?.phase).toBe('active')
  })
})

describe('acknowledge and silence', () => {
  it('acknowledge quiets an active alarm until the condition clears', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 15)
    const id = m.current()[0]!.id
    expect(m.acknowledge(id, T0 + 20_000).map((e) => e.event)).toEqual(['acknowledged'])
    expect(m.current()[0]?.phase).toBe('acknowledged')
    // No reminders while acknowledged, however long it lasts.
    expect(run(m, cond('liquidity_arrest', 'raise'), 21, 400)).toEqual([])
    expect(run(m, cond('liquidity_arrest', 'clear'), 401, 401)).toEqual(['ended@401'])
  })

  it('after an acknowledged alarm ends, a new crossing is a new alarm', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('haemorrhage', 'raise'), 0, 30)
    const first = m.current()[0]!.id
    m.acknowledge(first, T0 + 31_000)
    run(m, cond('haemorrhage', 'clear'), 32, 32)
    expect(run(m, cond('haemorrhage', 'raise'), 33, 63)).toEqual(['raised@63'])
    expect(m.current()[0]!.id).not.toBe(first)
  })

  it('silence pauses the sound for 2 minutes, then the alarm sounds again', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 15)
    const id = m.current()[0]!.id
    expect(m.silence(id, T0 + 20_000).map((e) => e.event)).toEqual(['silenced'])
    expect(m.current()[0]?.phase).toBe('active')
    expect(m.current()[0]?.silencedUntil).toBe(T0 + 20_000 + SILENCE_MS)
    expect(run(m, cond('liquidity_arrest', 'raise'), 21, 139)).toEqual([])
    expect(run(m, cond('liquidity_arrest', 'raise'), 140, 140)).toEqual(['reminder@140'])
  })

  it('an unacknowledged HIGH is re-sent every minute', () => {
    const m = new AlarmMachine(bed())
    const events = run(m, cond('liquidity_arrest', 'raise'), 0, 200)
    expect(events).toEqual(['raised@15', 'reminder@75', 'reminder@135', 'reminder@195'])
  })

  it('a MEDIUM alarm does not nag', () => {
    const m = new AlarmMachine(bed())
    expect(run(m, cond('haemorrhage', 'raise'), 0, 300)).toEqual(['raised@30'])
  })
})

describe('escalation', () => {
  it('an ignored MEDIUM that gets worse sounds as HIGH after 10 minutes', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('haemorrhage', 'raise', 20), 0, 30)
    const tenMin = ESCALATE_AFTER_MS / 1_000
    // Worse, but not for long enough yet.
    expect(run(m, cond('haemorrhage', 'raise', 30), 31, 30 + tenMin - 1)).toEqual([])
    expect(run(m, cond('haemorrhage', 'raise', 30), 30 + tenMin, 30 + tenMin)).toEqual([`escalated@${30 + tenMin}`])
    const alarm = m.current()[0]!
    expect(alarm.priority).toBe('MEDIUM')
    expect(alarm.soundAs).toBe('HIGH')
  })

  it('does not escalate if it is no worse than when it was raised', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('haemorrhage', 'raise', 20), 0, 30)
    expect(run(m, cond('haemorrhage', 'raise', 21), 31, 1_300)).toEqual([])
  })

  it('does not escalate once acknowledged', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('haemorrhage', 'raise', 20), 0, 30)
    m.acknowledge(m.current()[0]!.id, T0 + 40_000)
    expect(run(m, cond('haemorrhage', 'raise', 60), 41, 1_300)).toEqual([])
  })

  it('Seeker tier: an unanswered HIGH pages the second device after 60 s, once', () => {
    const m = new AlarmMachine(bed({ rapidResponse: true }))
    const events = run(m, cond('liquidity_arrest', 'raise'), 0, 140)
    expect(events).toEqual(['raised@15', 'rapid_response@75', 'reminder@75', 'reminder@135'])
  })

  it('standard tier never pages a second device', () => {
    const m = new AlarmMachine(bed())
    expect(run(m, cond('liquidity_arrest', 'raise'), 0, 140)).not.toContain('rapid_response@75')
  })
})

describe('labels, ordering and switches', () => {
  it('carries the bed label and recording date onto the alarm', () => {
    const m = new AlarmMachine(bed({ label: 'REPLAY', recordedAt: 123 }))
    run(m, cond('insider_dump', 'raise'), 0, 0)
    expect(m.current()[0]).toMatchObject({ label: 'REPLAY', recordedAt: 123, title: 'Insider dump', priority: 'HIGH' })
  })

  it('lists the worst alarm first', () => {
    const m = new AlarmMachine(bed())
    const t = thresholds()
    for (let s = 0; s <= 70; s++) m.step([cond('drift', 'raise'), cond('sell_pressure', 'raise'), cond('insider_dump', 'raise')], t, T0 + s * 1_000)
    expect(m.current().map((a) => a.kind)).toEqual(['insider_dump', 'sell_pressure', 'drift'])
  })

  it('switching an alarm off ends it', () => {
    const m = new AlarmMachine(bed())
    const t = thresholds()
    run(m, cond('haemorrhage', 'raise'), 0, 30, t)
    t.haemorrhage.enabled = false
    expect(run(m, cond('haemorrhage', 'raise'), 31, 31, t)).toEqual(['ended@31'])
  })

  it('keeps the worst numbers an alarm has seen', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('haemorrhage', 'raise', 20), 0, 30)
    run(m, cond('haemorrhage', 'raise', 35), 31, 31)
    run(m, cond('haemorrhage', 'hold', 18), 32, 32)
    expect(m.current()[0]?.explanation).toBe('haemorrhage at 35')
  })

  it('a drill sounds until acknowledged and is labelled DRILL', () => {
    const m = new AlarmMachine(bed())
    const t = thresholds()
    const events = m.inject({
      id: 'drill1', bedId: 'bed1', mint: 'Mint', symbol: 'TEST', kind: 'liquidity_arrest', priority: 'HIGH', soundAs: 'HIGH', label: 'DRILL', phase: 'active',
      title: 'Liquidity arrest', explanation: 'Drill.', evidence: [], raisedAt: T0, conditionClearedAt: null, acknowledgedAt: null, silencedUntil: null,
      escalatedAt: null, endedAt: null, exitedAt: null, recordedAt: null,
    })
    expect(events.map((e) => e.event)).toEqual(['raised'])
    // A real, quiet condition for the same kind does not end the drill.
    expect(m.step([cond('liquidity_arrest', 'clear')], t, T0 + 61_000).map((e) => e.event)).toEqual(['reminder'])
    expect(m.acknowledge('drill1', T0 + 62_000).map((e) => e.event)).toEqual(['acknowledged', 'ended'])
    expect(m.current()).toEqual([])
  })

  it('an exit marks recent alarms as acted on', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('liquidity_arrest', 'raise'), 0, 15)
    const touched = m.markExit(T0 + 120_000, 600_000)
    expect(touched).toHaveLength(1)
    expect(m.current()[0]?.exitedAt).toBe(T0 + 120_000)
  })
})

describe('across a server restart', () => {
  it('an acknowledged alarm stays acknowledged and is not raised again', () => {
    const before = new AlarmMachine(bed())
    expect(run(before, cond('cant_exit', 'raise'), 0, 60)).toEqual(['raised@60'])
    const alarm = before.current()[0]!
    before.acknowledge(alarm.id, T0 + 70_000)

    const after = new AlarmMachine(bed())
    after.restore(JSON.parse(JSON.stringify(before.snapshot())))
    expect(run(after, cond('cant_exit', 'raise'), 80, 400)).toEqual([])
    expect(after.current().map((a) => [a.id, a.phase])).toEqual([[alarm.id, before.current()[0]!.phase]])
  })

  it('an unanswered HIGH is still there, and still latches when the condition clears', () => {
    const before = new AlarmMachine(bed())
    run(before, cond('liquidity_arrest', 'raise'), 0, 15)
    const id = before.current()[0]!.id

    const after = new AlarmMachine(bed())
    after.restore(JSON.parse(JSON.stringify(before.snapshot())))
    expect(after.find(id)?.phase).toBe('active')
    expect(run(after, cond('liquidity_arrest', 'clear'), 20, 20)).toEqual(['cleared@20'])
    // HIGH latches: it stays on screen until someone answers it.
    expect(after.find(id)?.phase).toBe('latched')
  })

  it('drills are not carried over', () => {
    const m = new AlarmMachine(bed())
    run(m, cond('cant_exit', 'raise'), 0, 60)
    const drill = { ...m.current()[0]!, id: 'drill:1', label: 'DRILL' as const }
    m.inject(drill)
    expect(m.snapshot().map((s) => s.alarm.label)).toEqual(['LIVE'])
  })
})
