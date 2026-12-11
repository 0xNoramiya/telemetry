export function usd(n: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '––'
  const abs = Math.abs(n)
  if (opts.compact !== false) {
    if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
    if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
    if (abs >= 1e4) return `$${(n / 1e3).toFixed(1)}K`
  }
  if (abs >= 1) return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (abs === 0) return '$0'
  return `$${price(n)}`
}

/** Token prices span twelve orders of magnitude. Keep four significant digits, and fold long runs of zeros. */
export function price(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '––'
  const abs = Math.abs(n)
  if (abs >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 })
  if (abs >= 1) return n.toFixed(abs >= 100 ? 1 : abs >= 10 ? 2 : 3)
  if (abs === 0) return '0'
  const zeros = Math.max(0, -Math.floor(Math.log10(abs)) - 1)
  if (zeros >= 4) {
    // 0.0000018817 reads as 0.0₅1882: the subscript is the count of zeros after the point.
    const digits = Math.round(abs * 10 ** (zeros + 4))
    return `${n < 0 ? '-' : ''}0.0${subscript(zeros)}${String(digits).replace(/0+$/, '') || '0'}`
  }
  return n.toPrecision(4).replace(/\.?0+$/, '')
}

const SUB = '₀₁₂₃₄₅₆₇₈₉'
const subscript = (n: number) =>
  String(n)
    .split('')
    .map((d) => SUB[Number(d)])
    .join('')

export function pct(n: number | null | undefined, opts: { sign?: boolean } = {}): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '––'
  const abs = Math.abs(n)
  const body = abs >= 100 ? abs.toFixed(0) : abs >= 10 ? abs.toFixed(1) : abs.toFixed(2)
  // A real minus sign, not a hyphen: it is the same width as the plus.
  // A fall too small to show is not printed as "−0.00%".
  const sign = n < 0 && Number(body) !== 0 ? '−' : opts.sign ? '+' : ''
  return `${sign}${body}%`
}

export function amount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '––'
  const abs = Math.abs(n)
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (abs >= 1e4) return `${(n / 1e3).toFixed(1)}K`
  if (abs >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
  return n.toPrecision(3)
}

export function ago(at: number | null | undefined, now: number): string {
  if (!at) return 'never'
  const sec = Math.max(0, Math.round((now - at) / 1000))
  if (sec < 5) return 'now'
  if (sec < 90) return `${sec}s ago`
  const min = Math.round(sec / 60)
  if (min < 90) return `${min}m ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h}h ago`
  return `${Math.round(h / 24)}d ago`
}

export function clock(at: number): string {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function dateTime(at: number): string {
  const d = new Date(at)
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()]
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getDate()} ${month} ${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`
}

export const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`
