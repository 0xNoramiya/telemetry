import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { listedPoolIsSound } from '../cg/pool-choice.js'
import type { Holder, TokenInfo, TokenSummary } from '../cg/rest.js'
import type { DataMessage } from '../stream/messages.js'
import type { RecordingLine } from './sentinel.js'

export type ClipLine =
  | { rt: number; m: DataMessage }
  | { rt: number; info: TokenInfo }
  | { rt: number; holders: Holder[] }

/** One token's slice of a recording: everything needed to replay it through the engine. */
export interface Clip {
  summary: TokenSummary
  lines: ClipLine[]
  startRt: number
  endRt: number
}

export interface ClipIndexEntry {
  id: string
  file: string
  symbol: string
  /** Unix ms of the first recorded message. */
  recordedAt: number
  durationSec: number
  /** What the recording shows, in one line. */
  description: string
  /** Seconds into the clip where live playback should begin; earlier data is loaded as history. */
  startAtSec: number
}

export function parseLines(text: string): RecordingLine[] {
  const out: RecordingLine[] = []
  for (const raw of text.split('\n')) {
    if (!raw) continue
    try {
      out.push(JSON.parse(raw) as RecordingLine)
    } catch {
      // The recorder may have been killed mid-line.
    }
  }
  return out
}

/** Split a sentinel recording into one clip per admitted token. */
export function splitByToken(lines: RecordingLine[]): Clip[] {
  const clips = new Map<string, Clip>()
  const byPool = new Map<string, Clip>()
  for (const line of lines) {
    if ('meta' in line) {
      const meta = line.meta
      if (meta.event === 'admit') {
        const summary = meta.token as TokenSummary
        // A token watched twice becomes two clips; the later one replaces the earlier under the same key.
        const clip: Clip = { summary, lines: [], startRt: line.rt, endRt: line.rt }
        clips.set(`${summary.address}@${line.rt}`, clip)
        clips.set(summary.address, clip)
        // Pool messages are filed under both: recordings made before pool choice subscribed to the listed pool.
        if (summary.topPool) byPool.set(summary.topPool.address, clip)
        if (summary.monitorPool) byPool.set(summary.monitorPool.address, clip)
      } else if (meta.event === 'token_info') {
        clips.get(meta.token as string)?.lines.push({ rt: line.rt, info: meta.info as TokenInfo })
      } else if (meta.event === 'top_holders') {
        clips.get(meta.token as string)?.lines.push({ rt: line.rt, holders: meta.holders as Holder[] })
      }
      continue
    }
    const m = line.m
    const clip = m.c === 'G1' ? clips.get(m.ta) : m.c === 'G4' ? undefined : byPool.get(m.pa)
    if (!clip) continue
    clip.lines.push({ rt: line.rt, m })
    clip.endRt = line.rt
  }
  const unique = new Set<Clip>()
  for (const [key, clip] of clips) if (key.includes('@')) unique.add(clip)
  const out = [...unique].filter((c) => c.lines.length > 0)
  for (const clip of out) adoptStreamPool(clip)
  return out
}

/**
 * Early recordings were admitted on the pool REST listed first, which for a
 * token just off a launchpad can be the emptied launch pool. The price stream
 * in the same recording names the pool that actually held the liquidity, so a
 * replay follows that one. It then has price and liquidity but no order flow.
 */
function adoptStreamPool(clip: Clip) {
  const summary = clip.summary
  if (summary.monitorPool || listedPoolIsSound(summary.address, summary)) return
  for (const line of clip.lines) {
    if (!('m' in line) || line.m.c !== 'G1' || typeof line.m.pa !== 'string') continue
    if (line.m.pa === summary.topPool?.address) return
    const pool = line.m.pa
    summary.monitorPool = { address: pool, name: null, reserveUsd: line.m.r ?? null, createdAt: null, baseToken: null, quoteToken: null }
    // The trades and order flow in such a recording are the emptied pool's: a few dollars, and not
    // the pool being replayed. Showing them as its order flow would be wrong, so they are left out.
    clip.lines = clip.lines.filter((l) => !('m' in l) || l.m.c === 'G1' || l.m.c === 'G4' || l.m.pa === pool)
    return
  }
}

/** A clip file is a recording that holds exactly one token. */
export function loadClip(path: string): Clip {
  const clips = splitByToken(parseLines(readFileSync(path, 'utf8')))
  const clip = clips[0]
  if (!clip) throw new Error(`${basename(path)} holds no replayable token`)
  clip.lines.sort((a, b) => a.rt - b.rt)
  return clip
}

export function serialiseClip(clip: Clip): string {
  const out: RecordingLine[] = [{ rt: clip.startRt, meta: { event: 'admit', token: clip.summary } }]
  for (const line of clip.lines) {
    if ('m' in line) out.push(line)
    else if ('info' in line) out.push({ rt: line.rt, meta: { event: 'token_info', token: clip.summary.address, info: line.info } })
    else out.push({ rt: line.rt, meta: { event: 'top_holders', token: clip.summary.address, holders: line.holders } })
  }
  return `${out.map((l) => JSON.stringify(l)).join('\n')}\n`
}

/** Clips offered for replay: `<dir>/index.json` lists them. */
export function listClips(dir: string): ClipIndexEntry[] {
  const indexPath = join(dir, 'index.json')
  if (!existsSync(indexPath)) return []
  try {
    const entries = JSON.parse(readFileSync(indexPath, 'utf8')) as ClipIndexEntry[]
    const present = new Set(readdirSync(dir))
    return entries.filter((e) => present.has(e.file))
  } catch {
    return []
  }
}
