import { describe, expect, it } from 'vitest'
import { base58, looksLikeAddress } from './base58'
import { ago, amount, pct, price, usd } from './format'

describe('price', () => {
  it('keeps four significant digits across magnitudes', () => {
    expect(price(59.1253)).toBe('59.13')
    expect(price(4.6865)).toBe('4.686')
    expect(price(0.159667)).toBe('0.1597')
    expect(price(123456.7)).toBe('123,457')
  })

  it('folds long runs of zeros into a subscript count', () => {
    expect(price(0.0000018817)).toBe('0.0₅1882')
    expect(price(0.00001)).toBe('0.0₄1')
  })

  it('shows a dash, never NaN, when there is no value', () => {
    expect(price(null)).toBe('––')
    expect(price(Number.NaN)).toBe('––')
    expect(usd(undefined)).toBe('––')
    expect(pct(null)).toBe('––')
    expect(pct(-0.001, { sign: true })).toBe('+0.00%')
    expect(pct(-0.006, { sign: true })).toBe('−0.01%')
  })
})

describe('pct', () => {
  it('uses a true minus sign and an optional plus', () => {
    expect(pct(-31.42)).toBe('−31.4%')
    expect(pct(2.5, { sign: true })).toBe('+2.50%')
    expect(pct(150, { sign: true })).toBe('+150%')
  })
})

describe('usd and amount', () => {
  it('compacts large values', () => {
    expect(usd(16_055_411_369)).toBe('$16.06B')
    expect(usd(617_855)).toBe('$617.9K')
    expect(usd(284.4)).toBe('$284.40')
    expect(usd(1234.5, { compact: false })).toBe('$1,234.50')
    expect(amount(17_000_013.9)).toBe('17.00M')
  })
})

describe('ago', () => {
  it('reads as a person would say it', () => {
    const now = 1_800_000_000_000
    expect(ago(now - 2_000, now)).toBe('now')
    expect(ago(now - 42_000, now)).toBe('42s ago')
    expect(ago(now - 10 * 60_000, now)).toBe('10m ago')
    expect(ago(null, now)).toBe('never')
  })
})

describe('base58', () => {
  it('encodes bytes the way Solana prints them', () => {
    expect(base58(new Uint8Array(32))).toBe('11111111111111111111111111111111')
    expect(base58(new Uint8Array([0, 0, 1]))).toBe('112')
    expect(base58(new TextEncoder().encode('hello world'))).toBe('StV1DL6CwTryKyV')
  })

  it('tells an address from a typo', () => {
    expect(looksLikeAddress('So11111111111111111111111111111111111111112')).toBe(true)
    expect(looksLikeAddress('  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v ')).toBe(true)
    expect(looksLikeAddress('0xdeadbeef')).toBe(false)
    expect(looksLikeAddress('O0Il')).toBe(false)
  })
})
