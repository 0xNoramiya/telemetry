import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  ACTIONABLE_WINDOW_MS,
  ALARM_META,
  type Alarm,
  type AlarmKind,
  type BurdenReport,
  type BurdenRow,
  type BurdenSuggestion,
  type Thresholds,
} from '../protocol.js'

interface LogLine {
  at: number
  account: string
  alarm: Alarm
}

interface FilterLine {
  at: number
  account: string
  filtered: { bedId: string; mint: string; symbol: string; kind: AlarmKind }
}

const DAY = 24 * 60 * 60_000

/**
 * Append-only record of every alarm, kept as JSON lines. The burden report is
 * computed from it: how often each bed alarms, and how often anyone acts.
 */
export class AlarmLog {
  /** Latest snapshot of each alarm, per account. */
  private readonly alarms = new Map<string, Map<string, Alarm>>()
  private readonly filtered: FilterLine[] = []

  constructor(private readonly path: string | null) {
    if (!path || !existsSync(path)) return
    for (const raw of readFileSync(path, 'utf8').split('\n')) {
      if (!raw) continue
      try {
        const line = JSON.parse(raw) as LogLine | FilterLine
        if ('alarm' in line) this.remember(line.account, line.alarm)
        else this.filtered.push(line)
      } catch {
        // A torn last line after a crash is not worth refusing to start over.
      }
    }
  }

  record(account: string, alarm: Alarm, at: number) {
    // Alarm objects are mutated in place by the machine, so store a copy.
    const copy = structuredClone(alarm)
    this.remember(account, copy)
    this.append({ at, account, alarm: copy })
  }

  recordFiltered(account: string, filtered: FilterLine['filtered'], at: number) {
    const line = { at, account, filtered }
    this.filtered.push(line)
    this.append(line)
  }

  /** The user exited `mint`: alarms raised shortly before count as acted on. */
  markExit(account: string, mint: string, at: number) {
    for (const alarm of this.alarms.get(account)?.values() ?? []) {
      if (alarm.mint !== mint || alarm.exitedAt !== null || at - alarm.raisedAt > ACTIONABLE_WINDOW_MS || at < alarm.raisedAt) continue
      alarm.exitedAt = at
      this.append({ at, account, alarm })
    }
  }

  history(account: string, limit = 100): Alarm[] {
    return [...(this.alarms.get(account)?.values() ?? [])].sort((a, b) => b.raisedAt - a.raisedAt).slice(0, limit)
  }

  burden(account: string, now: number, thresholdsByBed: Map<string, Thresholds>, days = 7): BurdenReport {
    const since = now - days * DAY
    // Drills test the device and replays are yesterday's market. Neither says how noisy a token is for you.
    const alarms = [...(this.alarms.get(account)?.values() ?? [])].filter((a) => a.raisedAt >= since && a.label === 'LIVE')
    const filtered = this.filtered.filter((f) => f.account === account && f.at >= since)

    const first = alarms.reduce((min, a) => Math.min(min, a.raisedAt), now)
    // Rate over the time we have actually been watching. Under a day of history the app shows counts, not a rate.
    const observedMs = now - first
    const observedDays = Math.max(observedMs / DAY, 1 / 24)

    const groups = new Map<string, Alarm[]>()
    for (const alarm of alarms) {
      const list = groups.get(alarm.bedId)
      if (list) list.push(alarm)
      else groups.set(alarm.bedId, [alarm])
    }

    const rows: BurdenRow[] = []
    for (const [bedId, list] of groups) {
      const byKind: BurdenRow['byKind'] = {}
      for (const a of list) {
        const k = (byKind[a.kind] ??= { alarms: 0, acknowledged: 0, actionable: 0 })
        k.alarms += 1
        if (a.acknowledgedAt !== null) k.acknowledged += 1
        if (a.exitedAt !== null) k.actionable += 1
      }
      rows.push({
        bedId,
        mint: list[0]!.mint,
        symbol: list[0]!.symbol,
        alarms: list.length,
        alarmsPerDay: round1(list.length / observedDays),
        acknowledgedPct: pct(list.filter((a) => a.acknowledgedAt !== null).length, list.length),
        actionablePct: pct(list.filter((a) => a.exitedAt !== null).length, list.length),
        filteredByDelay: filtered.filter((f) => f.filtered.bedId === bedId).length,
        byKind,
        suggestion: suggest(byKind, thresholdsByBed.get(bedId)),
      })
    }
    rows.sort((a, b) => b.alarms - a.alarms)

    return {
      since: alarms.length > 0 ? first : since,
      days,
      observedMs,
      totals: {
        alarms: alarms.length,
        alarmsPerDay: round1(alarms.length / observedDays),
        acknowledgedPct: pct(alarms.filter((a) => a.acknowledgedAt !== null).length, alarms.length),
        actionablePct: pct(alarms.filter((a) => a.exitedAt !== null).length, alarms.length),
        filteredByDelay: filtered.length,
      },
      rows,
    }
  }

  private remember(account: string, alarm: Alarm) {
    let map = this.alarms.get(account)
    if (!map) this.alarms.set(account, (map = new Map()))
    map.set(alarm.id, alarm)
  }

  private append(line: LogLine | FilterLine) {
    if (!this.path) return
    mkdirSync(dirname(this.path), { recursive: true })
    appendFileSync(this.path, `${JSON.stringify(line)}\n`)
  }
}

const pct = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 100))
const round1 = (n: number) => Math.round(n * 10) / 10

/** How many alarms of one kind, with none acted on, before we suggest loosening it. */
const NOISY_AFTER = 4

/**
 * An alarm that keeps firing and never leads to action is training the user
 * to ignore it. Suggest the next looser setting for the noisiest such kind.
 * Never suggested for HIGH alarms: those are the ones we must not teach people to mute.
 */
function suggest(byKind: BurdenRow['byKind'], thresholds: Thresholds | undefined): BurdenSuggestion | null {
  if (!thresholds) return null
  let worst: { kind: AlarmKind; alarms: number } | null = null
  for (const [kind, stats] of Object.entries(byKind) as [AlarmKind, NonNullable<BurdenRow['byKind'][AlarmKind]>][]) {
    const meta = ALARM_META[kind]
    if (meta.priority === 'HIGH' || meta.priority === 'TECHNICAL') continue
    if (stats.alarms < NOISY_AFTER || stats.actionable > 0) continue
    if (!worst || stats.alarms > worst.alarms) worst = { kind, alarms: stats.alarms }
  }
  if (!worst) return null
  const meta = ALARM_META[worst.kind]
  const current = thresholds[worst.kind].level
  const next = Math.min(meta.max, Math.ceil((current * 1.5) / meta.step) * meta.step)
  if (next <= current) return null
  return {
    kind: worst.kind,
    level: next,
    text: `${meta.title} fired ${worst.alarms} times and you never acted on it. Raise it from ${current}${meta.unit} to ${next}${meta.unit}?`,
  }
}
