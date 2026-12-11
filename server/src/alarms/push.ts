import type { Alarm, AlarmEventKind, PushPayload } from '../protocol.js'

export interface PushResult {
  sent: number
  /** Tokens FCM says are gone, so the caller can forget them. */
  dead: string[]
}

export interface PushSender {
  readonly enabled: boolean
  send(tokens: string[], alarm: Alarm, event: AlarmEventKind): Promise<PushResult>
}

export function toPayload(alarm: Alarm, event: AlarmEventKind): PushPayload {
  return {
    type: 'alarm',
    event,
    alarmId: alarm.id,
    bedId: alarm.bedId,
    mint: alarm.mint,
    symbol: alarm.symbol,
    kind: alarm.kind,
    soundAs: alarm.soundAs,
    label: alarm.label,
    title: alarm.title,
    explanation: alarm.explanation,
    raisedAt: String(alarm.raisedAt),
  }
}

/** Used when no Firebase credentials are configured. Alarms still reach open apps over the socket. */
export class NoPush implements PushSender {
  readonly enabled = false
  async send(): Promise<PushResult> {
    return { sent: 0, dead: [] }
  }
}

/**
 * FCM data-only messages at high priority. Data-only, so our own background
 * handler draws the alarm (full-screen intent, alarm channel, looping sound)
 * instead of the system showing a plain notification. High priority, so the
 * message is delivered through Doze.
 */
export class FcmPush implements PushSender {
  readonly enabled = true

  private constructor(private readonly messaging: import('firebase-admin/messaging').Messaging) {}

  static async create(serviceAccountJson: string): Promise<FcmPush> {
    const { cert, initializeApp } = await import('firebase-admin/app')
    const { getMessaging } = await import('firebase-admin/messaging')
    const app = initializeApp({ credential: cert(JSON.parse(serviceAccountJson)) })
    return new FcmPush(getMessaging(app))
  }

  async send(tokens: string[], alarm: Alarm, event: AlarmEventKind): Promise<PushResult> {
    if (tokens.length === 0) return { sent: 0, dead: [] }
    const urgent = event === 'raised' || event === 'escalated' || event === 'reminder' || event === 'rapid_response'
    const response = await this.messaging.sendEachForMulticast({
      tokens,
      data: { ...toPayload(alarm, event) },
      android: {
        priority: urgent ? 'high' : 'normal',
        // An alarm that arrives ten minutes late is worse than none: let it expire.
        ttl: urgent ? 120_000 : 600_000,
        collapseKey: urgent ? undefined : alarm.id,
      },
    })
    const dead: string[] = []
    response.responses.forEach((r, i) => {
      const code = r.error?.code
      if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') dead.push(tokens[i]!)
    })
    return { sent: response.successCount, dead }
  }
}
