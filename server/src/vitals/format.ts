export function fmtUsd(n: number): string {
  const abs = Math.abs(n)
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  if (abs >= 1e4) return `$${(n / 1e3).toFixed(1)}K`
  if (abs >= 1) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`
  if (abs === 0) return '$0'
  // Small token prices: keep four significant digits rather than rounding to zero.
  return `$${n.toPrecision(4).replace(/\.?0+$/, '').replace(/e-(\d+)$/, (_, e: string) => `e-${e}`)}`
}

export function fmtPct(n: number): string {
  const abs = Math.abs(n)
  return `${abs >= 10 ? n.toFixed(0) : n.toFixed(1)}%`
}

export function fmtAgo(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1_000))
  if (sec < 90) return `${sec} s`
  const min = Math.round(sec / 60)
  if (min < 90) return `${min} min`
  return `${(min / 60).toFixed(1)} h`
}
