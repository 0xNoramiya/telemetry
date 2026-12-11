import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listClips, loadClip } from '../src/recorder/clip.js'
import { scanClip } from '../src/recorder/scan.js'

// These are real CoinGecko streams captured by the Sentinel recorder on 10 Dec 2026,
// run through the same engine that serves live beds. Nothing in them is synthetic.
const samples = join(import.meta.dirname, '../../recordings/sample')
const fixtures = join(import.meta.dirname, 'fixtures')

const kinds = (file: string, priority?: string) =>
  scanClip(loadClip(file))
    .raised.filter((r) => !priority || r.alarm.priority === priority)
    .map((r) => r.alarm.kind)

describe('recorded streams through the alarm engine', () => {
  it('raises a haemorrhage, then a HIGH liquidity arrest, on the NEURAWORLD collapse', () => {
    const result = scanClip(loadClip(join(samples, 'neuraworld-crash.jsonl')))
    // No crash alarm: that one needs order flow, and this recording's order flow came from the token's
    // emptied launch pool, so the replay leaves it out rather than pass it off as the live pool's.
    expect(result.raised.map((r) => `${r.alarm.priority} ${r.alarm.kind}`)).toEqual(['MEDIUM haemorrhage', 'HIGH liquidity_arrest'])

    const fall = result.raised[0]!
    // It fired within three minutes of admission, while most of the fall was still ahead.
    expect(fall.atSec).toBeLessThan(180)
    expect(fall.alarm.label).toBe('REPLAY')
    expect(fall.alarm.recordedAt).toBe(result.startRt)
    expect(fall.alarm.explanation).toMatch(/^Price is down \d+% in .+\.$/)
    expect(result.raised[1]!.alarm.explanation).toMatch(/^\d+% of the pool's money was pulled in .+\.$/)
    expect(result.lastPrice! / result.peakPrice).toBeLessThan(0.25)
  })

  it('raises a liquidity arrest when the MAXING pool is drained', () => {
    const result = scanClip(loadClip(join(samples, 'maxing-arrest.jsonl')))
    expect(result.raised.filter((r) => r.alarm.priority === 'HIGH').map((r) => r.alarm.kind)).toContain('liquidity_arrest')
    expect(result.lastReserve! / result.peakReserve).toBeLessThan(0.5)
  })

  it('stays out of HIGH on a token that only drifted', () => {
    // QLAUDIA lost 13% over six minutes with its pool intact: worth a LOW, not a wake-up.
    expect(kinds(join(fixtures, 'qlaudia-quiet.jsonl'), 'HIGH')).toEqual([])
    expect(kinds(join(fixtures, 'qlaudia-quiet.jsonl'), 'MEDIUM')).toEqual([])
    expect(kinds(join(fixtures, 'qlaudia-quiet.jsonl'))).toEqual(['drift'])
  })

  it('lets the delay absorb threshold crossings that did not last', () => {
    const result = scanClip(loadClip(join(samples, 'maxing-arrest.jsonl')))
    expect(result.filteredByDelay).toBeGreaterThan(0)
  })

  it('offers every indexed clip for replay, and each one loads', () => {
    const clips = listClips(samples)
    expect(clips.map((c) => c.id).sort()).toEqual(['maxing-arrest', 'neuraworld-crash'])
    for (const entry of clips) {
      const clip = loadClip(join(samples, entry.file))
      expect(clip.summary.symbol).toBe(entry.symbol)
      expect(entry.recordedAt).toBe(clip.startRt)
      expect(entry.startAtSec).toBeLessThan(entry.durationSec)
    }
  })
})
