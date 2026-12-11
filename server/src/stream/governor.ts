import type { ChannelCode } from './messages.js'

/** CoinGecko bills 0.1 credit per WebSocket response and 1 per REST call. */
export const WS_CREDIT_PER_MESSAGE = 0.1
export const REST_CREDIT_PER_CALL = 1

export type Consumer = 'beds' | 'recorder'

export interface GovernorBudgets {
  /** All consumers, all channels, per UTC day. */
  daily: number
  /** G2 trades only, per UTC day. Over this, insider watch is shed. */
  g2Daily: number
  /** Sentinel recorder only, per UTC day. Over this, the recorder stops. */
  recorderDaily: number
}

export interface GovernorSnapshot {
  day: string
  budgets: GovernorBudgets
  spent: { total: number; ws: number; rest: number; g2: number; recorder: number }
  remaining: { daily: number; g2Daily: number; recorderDaily: number }
  messages: Record<ChannelCode, number>
  restCalls: number
  /** Heaviest subscriptions today, by credits. */
  top: { channel: ChannelCode; key: string; consumer: Consumer; messages: number; credits: number }[]
  shed: { g2: boolean; recorder: boolean; all: boolean }
  lifetimeCredits: number
}

interface DayCounters {
  day: string
  messages: Record<ChannelCode, number>
  restCalls: number
  recorderMessages: number
  recorderRest: number
  perSub: Map<string, { channel: ChannelCode; key: string; consumer: Consumer; messages: number }>
}

export interface GovernorState {
  day: string
  messages: Record<ChannelCode, number>
  restCalls: number
  recorderMessages: number
  recorderRest: number
  lifetimeCredits: number
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

const emptyDay = (day: string): DayCounters => ({
  day,
  messages: { G1: 0, G2: 0, G4: 0, G5: 0 },
  restCalls: 0,
  recorderMessages: 0,
  recorderRest: 0,
  perSub: new Map(),
})

/**
 * Counts every billable response and answers "may I keep this subscription?".
 *
 * It does not unsubscribe anything itself. Callers ask `allow*` before
 * subscribing and on a timer, and shed load when the answer turns false.
 */
export class CreditGovernor {
  private counters: DayCounters
  private lifetimeCredits = 0

  constructor(
    private readonly budgets: GovernorBudgets,
    private readonly now: () => number = Date.now,
    restore?: GovernorState,
  ) {
    this.counters = emptyDay(utcDay(this.now()))
    if (restore) {
      this.lifetimeCredits = restore.lifetimeCredits
      if (restore.day === this.counters.day) {
        this.counters.messages = { ...restore.messages }
        this.counters.restCalls = restore.restCalls
        this.counters.recorderMessages = restore.recorderMessages
        this.counters.recorderRest = restore.recorderRest
      }
    }
  }

  private roll() {
    const day = utcDay(this.now())
    if (day !== this.counters.day) this.counters = emptyDay(day)
  }

  recordMessage(channel: ChannelCode, key: string, consumer: Consumer) {
    this.roll()
    this.counters.messages[channel] += 1
    this.lifetimeCredits += WS_CREDIT_PER_MESSAGE
    if (consumer === 'recorder') this.counters.recorderMessages += 1
    const id = `${channel}|${key}`
    const sub = this.counters.perSub.get(id)
    if (sub) sub.messages += 1
    else this.counters.perSub.set(id, { channel, key, consumer, messages: 1 })
  }

  recordRest(consumer: Consumer, calls = 1) {
    this.roll()
    this.counters.restCalls += calls
    this.lifetimeCredits += calls * REST_CREDIT_PER_CALL
    if (consumer === 'recorder') this.counters.recorderRest += calls
  }

  private wsMessages() {
    const m = this.counters.messages
    return m.G1 + m.G2 + m.G4 + m.G5
  }

  private spentTotal() {
    return this.wsMessages() * WS_CREDIT_PER_MESSAGE + this.counters.restCalls * REST_CREDIT_PER_CALL
  }

  private spentG2() {
    return this.counters.messages.G2 * WS_CREDIT_PER_MESSAGE
  }

  private spentRecorder() {
    return (
      this.counters.recorderMessages * WS_CREDIT_PER_MESSAGE + this.counters.recorderRest * REST_CREDIT_PER_CALL
    )
  }

  /** False once the whole day's budget is gone. Beds fall back to REST lead checks. */
  allowStreaming(): boolean {
    this.roll()
    return this.spentTotal() < this.budgets.daily
  }

  /** G2 is the expensive channel: a busy pool pushes ~10 messages a second. */
  allowTrades(): boolean {
    this.roll()
    return this.allowStreaming() && this.spentG2() < this.budgets.g2Daily
  }

  allowRecorder(): boolean {
    this.roll()
    return this.allowStreaming() && this.spentRecorder() < this.budgets.recorderDaily
  }

  snapshot(): GovernorSnapshot {
    this.roll()
    const total = this.spentTotal()
    const g2 = this.spentG2()
    const recorder = this.spentRecorder()
    const top = [...this.counters.perSub.values()]
      .sort((a, b) => b.messages - a.messages)
      .slice(0, 15)
      .map((s) => ({ ...s, credits: round1(s.messages * WS_CREDIT_PER_MESSAGE) }))
    return {
      day: this.counters.day,
      budgets: this.budgets,
      spent: {
        total: round1(total),
        ws: round1(this.wsMessages() * WS_CREDIT_PER_MESSAGE),
        rest: this.counters.restCalls * REST_CREDIT_PER_CALL,
        g2: round1(g2),
        recorder: round1(recorder),
      },
      remaining: {
        daily: round1(Math.max(0, this.budgets.daily - total)),
        g2Daily: round1(Math.max(0, this.budgets.g2Daily - g2)),
        recorderDaily: round1(Math.max(0, this.budgets.recorderDaily - recorder)),
      },
      messages: { ...this.counters.messages },
      restCalls: this.counters.restCalls,
      top,
      shed: { g2: !this.allowTrades(), recorder: !this.allowRecorder(), all: !this.allowStreaming() },
      lifetimeCredits: round1(this.lifetimeCredits),
    }
  }

  state(): GovernorState {
    this.roll()
    return {
      day: this.counters.day,
      messages: { ...this.counters.messages },
      restCalls: this.counters.restCalls,
      recorderMessages: this.counters.recorderMessages,
      recorderRest: this.counters.recorderRest,
      lifetimeCredits: this.lifetimeCredits,
    }
  }
}

const round1 = (n: number) => Math.round(n * 10) / 10
