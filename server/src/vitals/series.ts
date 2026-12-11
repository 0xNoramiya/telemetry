export interface Sample {
  t: number
  v: number
}

/**
 * A time series with a fixed look-back. Samples closer together than
 * `minGapMs` overwrite each other, which bounds memory on a busy stream
 * (G1 can tick every second) without losing the latest value.
 */
export class Series {
  private times: number[] = []
  private values: number[] = []

  constructor(
    private readonly retentionMs: number,
    private readonly minGapMs = 1_000,
  ) {}

  get length() {
    return this.times.length
  }

  push(t: number, v: number) {
    const n = this.times.length
    const lastT = this.times[n - 1]
    if (lastT !== undefined && t < lastT) return
    if (n >= 2 && lastT !== undefined && t - (this.times[n - 2] ?? 0) < this.minGapMs) {
      this.times[n - 1] = t
      this.values[n - 1] = v
    } else {
      this.times.push(t)
      this.values.push(v)
    }
    const cutoff = t - this.retentionMs
    if ((this.times[0] ?? t) < cutoff) {
      const keepFrom = this.lowerBound(cutoff)
      if (keepFrom > 256 || keepFrom > this.times.length / 2) {
        this.times = this.times.slice(keepFrom)
        this.values = this.values.slice(keepFrom)
      }
    }
  }

  last(): Sample | null {
    const n = this.times.length
    return n === 0 ? null : { t: this.times[n - 1]!, v: this.values[n - 1]! }
  }

  /** Latest sample at or before `t`. */
  at(t: number): Sample | null {
    const i = this.lowerBound(t + 1) - 1
    return i < 0 ? null : { t: this.times[i]!, v: this.values[i]! }
  }

  /** Highest sample in [now - windowMs, now]. The most recent one wins a tie. */
  max(now: number, windowMs: number): Sample | null {
    return this.extreme(now, windowMs, (a, b) => a >= b)
  }

  min(now: number, windowMs: number): Sample | null {
    return this.extreme(now, windowMs, (a, b) => a <= b)
  }

  /** How much history the window actually holds, in ms. */
  coverage(now: number, windowMs: number): number {
    const i = this.lowerBound(now - windowMs)
    const first = this.times[i]
    return first === undefined || first > now ? 0 : now - first
  }

  private extreme(now: number, windowMs: number, better: (candidate: number, best: number) => boolean): Sample | null {
    let best: Sample | null = null
    for (let i = this.lowerBound(now - windowMs); i < this.times.length; i++) {
      const t = this.times[i]!
      if (t > now) break
      const v = this.values[i]!
      if (best === null || better(v, best.v)) best = { t, v }
    }
    return best
  }

  /** First index whose time is >= t. */
  private lowerBound(t: number): number {
    let lo = 0
    let hi = this.times.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.times[mid]! < t) lo = mid + 1
      else hi = mid
    }
    return lo
  }
}
