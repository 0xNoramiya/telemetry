import type { BedManager } from '../beds/manager.js'
import type { Clip, ClipLine } from './clip.js'
import type { TokenState } from '../vitals/token-state.js'

export interface ReplayOptions {
  /** 1 keeps the alarm windows true to the recording. Faster compresses them too, and the bed says so. */
  speed?: number
  /** Seconds into the clip where playback begins. Earlier data is loaded at once as history. */
  startAtSec?: number
}

export function applyClipLine(state: TokenState, line: ClipLine, at: number, toReal: (rt: number) => number) {
  if ('info' in line) state.applyInfo(line.info, at)
  else if ('holders' in line) state.applyHolders(line.holders, at)
  else if (line.m.c === 'G1') state.applyPrice(line.m, at)
  else if (line.m.c === 'G5') state.applyPoolStats(line.m, at)
  // A trade carries its own timestamp; move it onto the playback clock with everything else.
  else if (line.m.c === 'G2') state.applyTrade({ ...line.m, t: typeof line.m.t === 'number' ? toReal(line.m.t) : line.m.t }, at)
}

/**
 * Stream a recording into a REPLAY bed through the same engine and alarm
 * machine the live beds use. Nothing here decides what alarms: the recorded
 * messages do.
 */
export function startReplay(manager: BedManager, accountKey: string, clip: Clip, options: ReplayOptions = {}, now: () => number = Date.now) {
  const speed = Math.min(Math.max(options.speed ?? 1, 0.25), 20)
  const startRec = clip.startRt + (options.startAtSec ?? 0) * 1_000
  const startReal = now()
  const toReal = (rt: number) => startReal + (rt - startRec) / speed
  const recordedAtOf = (t: number) => Math.round(startRec + (t - startReal) * speed)

  let timer: NodeJS.Timeout | null = null
  let stopped = false
  const { bedId, monitor, finish } = manager.admitReplay(accountKey, {
    summary: clip.summary,
    recordedAtOf,
    speed,
    onDischarge: () => {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  })

  let index = 0
  // History: everything before the start point lands in the past, so the bed opens with waveforms drawn.
  while (index < clip.lines.length && clip.lines[index]!.rt < startRec) {
    const line = clip.lines[index++]!
    applyClipLine(monitor.state, line, toReal(line.rt), toReal)
  }

  const pump = () => {
    if (stopped) return
    const t = now()
    while (index < clip.lines.length && toReal(clip.lines[index]!.rt) <= t) {
      const line = clip.lines[index++]!
      applyClipLine(monitor.state, line, toReal(line.rt), toReal)
    }
    const next = clip.lines[index]
    if (!next) {
      // Let the last alarms settle before freezing the bed.
      timer = setTimeout(finish, 30_000)
      timer.unref?.()
      return
    }
    timer = setTimeout(pump, Math.max(20, toReal(next.rt) - now()))
    timer.unref?.()
  }
  pump()

  return { bedId, durationSec: Math.round((clip.endRt - startRec) / speed / 1_000) }
}
