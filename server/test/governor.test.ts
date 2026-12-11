import { describe, expect, it } from 'vitest'
import { CreditGovernor } from '../src/stream/governor.js'

const DAY = 86_400_000
const budgets = { daily: 10, g2Daily: 2, recorderDaily: 3 }

describe('CreditGovernor', () => {
  it('bills 0.1 credit per stream message and 1 per REST call', () => {
    const governor = new CreditGovernor(budgets, () => 0)
    for (let i = 0; i < 15; i++) governor.recordMessage('G1', 'solana:a', 'beds')
    governor.recordRest('beds', 2)
    const snap = governor.snapshot()
    expect(snap.spent.ws).toBeCloseTo(1.5)
    expect(snap.spent.rest).toBe(2)
    expect(snap.spent.total).toBeCloseTo(3.5)
    expect(snap.remaining.daily).toBeCloseTo(6.5)
  })

  it('sheds trades first, then the recorder, then everything', () => {
    const governor = new CreditGovernor(budgets, () => 0)
    expect(governor.allowTrades()).toBe(true)
    for (let i = 0; i < 20; i++) governor.recordMessage('G2', 'solana:p', 'beds')
    expect(governor.allowTrades()).toBe(false)
    expect(governor.allowStreaming()).toBe(true)
    expect(governor.allowRecorder()).toBe(true)

    governor.recordRest('recorder', 3)
    expect(governor.allowRecorder()).toBe(false)
    expect(governor.allowStreaming()).toBe(true)

    governor.recordRest('beds', 5)
    expect(governor.allowStreaming()).toBe(false)
  })

  it('names the subscriptions that cost the most', () => {
    const governor = new CreditGovernor(budgets, () => 0)
    for (let i = 0; i < 3; i++) governor.recordMessage('G1', 'solana:quiet', 'beds')
    for (let i = 0; i < 9; i++) governor.recordMessage('G2', 'solana:busy', 'recorder')
    expect(governor.snapshot().top[0]).toMatchObject({ channel: 'G2', key: 'solana:busy', consumer: 'recorder', messages: 9 })
  })

  it('starts a fresh budget at midnight UTC', () => {
    let now = DAY - 1_000
    const governor = new CreditGovernor(budgets, () => now)
    governor.recordRest('beds', 10)
    expect(governor.allowStreaming()).toBe(false)
    now = DAY + 1_000
    expect(governor.allowStreaming()).toBe(true)
    expect(governor.snapshot().spent.total).toBe(0)
  })

  it('carries the count across a restart on the same day, and drops it on a later one', () => {
    const first = new CreditGovernor(budgets, () => 1_000)
    first.recordRest('beds', 4)
    const saved = first.state()

    expect(new CreditGovernor(budgets, () => 2_000, saved).snapshot().spent.total).toBe(4)
    expect(new CreditGovernor(budgets, () => DAY + 2_000, saved).snapshot().spent.total).toBe(0)
  })
})
