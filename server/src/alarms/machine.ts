import {
  ALARM_META,
  ESCALATE_AFTER_MS,
  ESCALATE_WORSENING,
  RAPID_RESPONSE_AFTER_MS,
  SILENCE_MS,
  type Alarm,
  type AlarmEventKind,
  type AlarmKind,
  type DataLabel,
  type Thresholds,
} from '../protocol.js'
import type { ConditionEval } from '../vitals/conditions.js'

export interface AlarmEvent {
  event: AlarmEventKind
  alarm: Alarm
}

export interface BedIdentity {
  bedId: string
  mint: string
  symbol: string
  label: DataLabel
  /** REPLAY only. */
  recordedAt: number | null
  /** Seeker tier: page a second device when a HIGH goes unanswered. */
  rapidResponse: boolean
}

interface Track {
  /** When the condition first crossed its level, while we wait out the alarm delay. */
  pendingSince: number | null
  alarm: Alarm | null
  severityAtRaise: number
  lastReminderAt: number
  rapidSent: boolean
}

/** One raised alarm and where it stands, as kept across a server restart. */
export interface SavedTrack {
  kind: AlarmKind
  alarm: Alarm
  severityAtRaise: number
  lastReminderAt: number
  rapidSent: boolean
}

/** An unacknowledged HIGH is re-sent this often, in case the first push was lost. */
const HIGH_REMINDER_MS = 60_000

/**
 * The alarm state machine for one bed. Pure: feed it condition evaluations
 * and a clock, and it says which alarm events to deliver.
 *
 * It applies the alarm-fatigue controls bedside monitors use:
 *  - delay: a condition must persist before it alarms
 *  - hysteresis: it must recover past a reset level before it clears
 *    (the reset level lives in the condition's `clear`)
 *  - latching: HIGH stays on screen until acknowledged, even once cleared
 *  - silence vs acknowledge: silence pauses the sound, acknowledge ends the alarm
 *  - escalation: an ignored MEDIUM that keeps getting worse sounds as HIGH
 */
export class AlarmMachine {
  private readonly tracks = new Map<string, Track>()
  /** Crossings that came and went inside the delay, per kind. The burden report shows them. */
  readonly filteredByDelay: Partial<Record<AlarmKind, number>> = {}
  private sequence = 0

  constructor(private bed: BedIdentity) {}

  setIdentity(bed: BedIdentity) {
    this.bed = bed
  }

  /** Alarms that should be on screen, worst first. */
  current(): Alarm[] {
    const rank = { HIGH: 0, MEDIUM: 1, TECHNICAL: 2, LOW: 3 } as const
    return [...this.tracks.values()]
      .map((t) => t.alarm)
      .filter((a): a is Alarm => a !== null)
      .sort((a, b) => rank[a.soundAs] - rank[b.soundAs] || b.raisedAt - a.raisedAt)
  }

  /** The alarms a restart must not forget. Drills, and conditions still inside their delay, are left out. */
  snapshot(): SavedTrack[] {
    const saved: SavedTrack[] = []
    for (const [key, track] of this.tracks) {
      if (!track.alarm || key.startsWith('injected:')) continue
      saved.push({
        kind: track.alarm.kind,
        alarm: track.alarm,
        severityAtRaise: track.severityAtRaise,
        lastReminderAt: track.lastReminderAt,
        rapidSent: track.rapidSent,
      })
    }
    return saved
  }

  /** Picks up where the last run stopped: the same alarms in the same phase, so nothing is raised twice. */
  restore(saved: SavedTrack[]) {
    for (const s of saved) {
      this.tracks.set(s.kind, {
        pendingSince: null,
        alarm: structuredClone(s.alarm),
        severityAtRaise: s.severityAtRaise,
        lastReminderAt: s.lastReminderAt,
        rapidSent: s.rapidSent,
      })
    }
  }

  find(alarmId: string): Alarm | null {
    for (const track of this.tracks.values()) if (track.alarm?.id === alarmId) return track.alarm
    return null
  }

  step(evals: ConditionEval[], thresholds: Thresholds, now: number): AlarmEvent[] {
    const events: AlarmEvent[] = []
    for (const e of evals) this.stepOne(e, thresholds, now, events)
    this.stepInjected(now, events)
    return events
  }

  private track(key: string): Track {
    let track = this.tracks.get(key)
    if (!track) {
      track = { pendingSince: null, alarm: null, severityAtRaise: 0, lastReminderAt: 0, rapidSent: false }
      this.tracks.set(key, track)
    }
    return track
  }

  private stepOne(e: ConditionEval, thresholds: Thresholds, now: number, events: AlarmEvent[]) {
    const setting = thresholds[e.kind]
    const meta = ALARM_META[e.kind]
    const track = this.track(e.kind)
    const alarm = track.alarm

    if (!setting.enabled) {
      track.pendingSince = null
      if (alarm) this.end(track, now, events)
      return
    }

    if (!alarm) {
      if (!e.raise) {
        if (track.pendingSince !== null) {
          this.filteredByDelay[e.kind] = (this.filteredByDelay[e.kind] ?? 0) + 1
          track.pendingSince = null
        }
        return
      }
      track.pendingSince ??= now
      if (now - track.pendingSince < setting.delaySec * 1_000) return
      track.pendingSince = null
      track.severityAtRaise = e.severity
      track.lastReminderAt = now
      track.rapidSent = false
      track.alarm = {
        id: `${this.bed.bedId}:${e.kind}:${now.toString(36)}${(this.sequence++).toString(36)}`,
        bedId: this.bed.bedId,
        mint: this.bed.mint,
        symbol: this.bed.symbol,
        kind: e.kind,
        priority: meta.priority,
        soundAs: meta.priority,
        label: this.bed.label,
        phase: 'active',
        title: meta.title,
        explanation: e.explanation,
        evidence: e.evidence,
        raisedAt: now,
        conditionClearedAt: null,
        acknowledgedAt: null,
        silencedUntil: null,
        escalatedAt: null,
        endedAt: null,
        exitedAt: null,
        recordedAt: this.bed.recordedAt,
      }
      events.push({ event: 'raised', alarm: track.alarm })
      return
    }

    switch (alarm.phase) {
      case 'active': {
        if (e.clear) {
          alarm.conditionClearedAt = now
          if (meta.latching) {
            // The danger passed but nobody has seen it yet. Keep it on screen, stop the sound.
            alarm.phase = 'latched'
            alarm.silencedUntil = null
            events.push({ event: 'cleared', alarm })
          } else {
            this.end(track, now, events)
          }
          return
        }
        // Keep the worst numbers the alarm has seen, not the first.
        if (e.raise && e.severity >= track.severityAtRaise) {
          alarm.explanation = e.explanation
          alarm.evidence = e.evidence
        }
        if (
          alarm.priority === 'MEDIUM' &&
          alarm.escalatedAt === null &&
          now - alarm.raisedAt >= ESCALATE_AFTER_MS &&
          e.severity >= track.severityAtRaise * ESCALATE_WORSENING
        ) {
          alarm.soundAs = 'HIGH'
          alarm.escalatedAt = now
          alarm.silencedUntil = null
          track.lastReminderAt = now
          events.push({ event: 'escalated', alarm })
          return
        }
        if (alarm.silencedUntil !== null) {
          if (now < alarm.silencedUntil) return
          alarm.silencedUntil = null
          track.lastReminderAt = now
          events.push({ event: 'reminder', alarm })
          return
        }
        if (alarm.soundAs === 'HIGH') {
          const unanswered = now - (alarm.escalatedAt ?? alarm.raisedAt)
          if (this.bed.rapidResponse && !track.rapidSent && unanswered >= RAPID_RESPONSE_AFTER_MS) {
            track.rapidSent = true
            events.push({ event: 'rapid_response', alarm })
          }
          if (now - track.lastReminderAt >= HIGH_REMINDER_MS) {
            track.lastReminderAt = now
            events.push({ event: 'reminder', alarm })
          }
        }
        return
      }
      case 'acknowledged':
        // Seen and accepted. Stay quiet until the condition clears; a new crossing is a new alarm.
        if (e.clear) this.end(track, now, events)
        return
      case 'latched':
        if (e.raise) {
          alarm.phase = 'active'
          alarm.conditionClearedAt = null
          alarm.explanation = e.explanation
          alarm.evidence = e.evidence
          track.lastReminderAt = now
          events.push({ event: 'reminder', alarm })
        }
        return
      case 'ended':
        track.alarm = null
        return
    }
  }

  /** Drill alarms have no condition behind them: they sound until acknowledged. */
  private stepInjected(now: number, events: AlarmEvent[]) {
    for (const [key, track] of this.tracks) {
      if (!key.startsWith('injected:') || !track.alarm) continue
      const alarm = track.alarm
      if (alarm.phase !== 'active') continue
      if (alarm.silencedUntil !== null) {
        if (now < alarm.silencedUntil) continue
        alarm.silencedUntil = null
        track.lastReminderAt = now
        events.push({ event: 'reminder', alarm })
      } else if (alarm.soundAs === 'HIGH' && now - track.lastReminderAt >= HIGH_REMINDER_MS) {
        track.lastReminderAt = now
        events.push({ event: 'reminder', alarm })
      }
    }
  }

  private end(track: Track, now: number, events: AlarmEvent[]) {
    const alarm = track.alarm
    if (!alarm) return
    alarm.phase = 'ended'
    alarm.endedAt = now
    alarm.silencedUntil = null
    track.alarm = null
    events.push({ event: 'ended', alarm })
  }

  /** "Acknowledge": I have seen it. Ends a latched alarm, quiets an active one. */
  acknowledge(alarmId: string, now: number): AlarmEvent[] {
    const events: AlarmEvent[] = []
    for (const [key, track] of this.tracks) {
      const alarm = track.alarm
      if (alarm?.id !== alarmId) continue
      alarm.acknowledgedAt ??= now
      alarm.silencedUntil = null
      if (alarm.phase === 'latched' || key.startsWith('injected:')) {
        events.push({ event: 'acknowledged', alarm })
        this.end(track, now, events)
      } else if (alarm.phase === 'active') {
        alarm.phase = 'acknowledged'
        events.push({ event: 'acknowledged', alarm })
      }
    }
    return events
  }

  /** "Silence 2 min": stop the sound, keep the alarm. It sounds again if still unanswered. */
  silence(alarmId: string, now: number): AlarmEvent[] {
    const alarm = this.find(alarmId)
    if (!alarm || alarm.phase !== 'active') return []
    alarm.silencedUntil = now + SILENCE_MS
    return [{ event: 'silenced', alarm }]
  }

  /** The user sold. Any alarm raised in the last `windowMs` counts as acted on. */
  markExit(now: number, windowMs: number): Alarm[] {
    const touched: Alarm[] = []
    for (const track of this.tracks.values()) {
      const alarm = track.alarm
      if (alarm && alarm.exitedAt === null && now - alarm.raisedAt <= windowMs) {
        alarm.exitedAt = now
        touched.push(alarm)
      }
    }
    return touched
  }

  /** Put a ready-made alarm on the bed (drills). */
  inject(alarm: Alarm): AlarmEvent[] {
    const track = this.track(`injected:${alarm.id}`)
    track.alarm = alarm
    track.lastReminderAt = alarm.raisedAt
    return [{ event: 'raised', alarm }]
  }

  /** End everything, e.g. when the bed is discharged. */
  endAll(now: number): AlarmEvent[] {
    const events: AlarmEvent[] = []
    for (const track of this.tracks.values()) this.end(track, now, events)
    return events
  }
}
