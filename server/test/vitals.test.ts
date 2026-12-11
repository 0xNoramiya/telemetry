import { describe, expect, it } from 'vitest'
import { buildVitals } from '../src/vitals/vitals.js'
import { T0, feedPrice, newState } from './helpers.js'

const at = (sec: number) => T0 + sec * 1_000

describe('five minute change', () => {
  it('is blank until four minutes of history are held', () => {
    const state = newState()
    feedPrice(state, 0, 120, () => ({ p: 1 }))
    expect(buildVitals(state, at(120), { insiderWatch: false }).priceChange5m).toBeNull()
    feedPrice(state, 121, 310, () => ({ p: 1.1 }))
    expect(buildVitals(state, at(310), { insiderWatch: false }).priceChange5m).toBeCloseTo(10)
  })

  it('reads a price that has not moved as no change, not as no data', () => {
    // Seen live on SOL: a steady price sends a sample every few minutes.
    const state = newState()
    feedPrice(state, 0, 0, () => ({ p: 2 }))
    feedPrice(state, 400, 400, () => ({ p: 2 }))
    expect(buildVitals(state, at(420), { insiderWatch: false }).priceChange5m).toBe(0)
  })

  it('does not stretch a reading from long ago over the window', () => {
    const state = newState()
    feedPrice(state, 0, 0, () => ({ p: 2 }))
    feedPrice(state, 1_000, 1_000, () => ({ p: 1 }))
    expect(buildVitals(state, at(1_010), { insiderWatch: false }).priceChange5m).toBeNull()
  })
})
