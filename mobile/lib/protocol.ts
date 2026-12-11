// GENERATED from server/src/protocol.ts by scripts/sync-protocol.sh. Edit that file, not this one.

// The contract between server and app. Types and constants only, no imports,
// so the mobile package can take a straight copy (`npm run sync:protocol`).

export type Priority = 'HIGH' | 'MEDIUM' | 'LOW' | 'TECHNICAL'

export type AlarmKind =
  | 'liquidity_arrest'
  | 'insider_dump'
  | 'crash'
  | 'haemorrhage'
  | 'sell_pressure'
  | 'security_change'
  | 'concentration_rising'
  | 'drift'
  | 'cant_exit'
  | 'leads_off'

/** Where a bed's data comes from. Anything but LIVE must be labelled on screen. */
export type DataLabel = 'LIVE' | 'REPLAY' | 'DRILL'

export interface AlarmSetting {
  enabled: boolean
  /** The one number the user tunes. Its meaning and unit come from ALARM_META. */
  level: number
  /** The condition must hold this long before it alarms. */
  delaySec: number
}

export type Thresholds = Record<AlarmKind, AlarmSetting>

export interface AlarmMeta {
  priority: Priority
  title: string
  /** What `level` measures, for the thresholds editor. */
  levelLabel: string
  unit: '%' | 'pts' | 'x' | 'min'
  min: number
  max: number
  step: number
  /** Evaluation window in seconds, where the condition has one. */
  windowSec: number | null
  /** HIGH alarms stay on screen until acknowledged, even after the condition clears. */
  latching: boolean
  feeds: string
}

export const ALARM_KINDS: AlarmKind[] = [
  'liquidity_arrest',
  'insider_dump',
  'crash',
  'haemorrhage',
  'sell_pressure',
  'security_change',
  'concentration_rising',
  'drift',
  'cant_exit',
  'leads_off',
]

export const ALARM_META: Record<AlarmKind, AlarmMeta> = {
  liquidity_arrest: {
    priority: 'HIGH',
    title: 'Liquidity arrest',
    levelLabel: 'Pool liquidity lost within 5 min',
    unit: '%',
    min: 20,
    max: 90,
    step: 5,
    windowSec: 300,
    latching: true,
    feeds: 'G1 pool reserve and total reserve',
  },
  insider_dump: {
    priority: 'HIGH',
    title: 'Insider dump',
    levelLabel: 'Supply sold by one insider wallet',
    unit: '%',
    min: 0.5,
    max: 10,
    step: 0.5,
    windowSec: 600,
    latching: true,
    feeds: 'G2 trades, token info, top holders',
  },
  crash: {
    priority: 'HIGH',
    title: 'Crash',
    levelLabel: 'Price fall within 5 min, on heavy selling',
    unit: '%',
    min: 15,
    max: 80,
    step: 5,
    windowSec: 300,
    latching: true,
    feeds: 'G1 price, G5 5 min flow',
  },
  haemorrhage: {
    priority: 'MEDIUM',
    title: 'Haemorrhage',
    levelLabel: 'Price fall within 15 min',
    unit: '%',
    min: 5,
    max: 60,
    step: 5,
    windowSec: 900,
    latching: false,
    feeds: 'G1 price',
  },
  sell_pressure: {
    priority: 'MEDIUM',
    title: 'Sell pressure',
    levelLabel: 'Sell volume over buy volume, 15 min',
    unit: 'x',
    min: 1.5,
    max: 10,
    step: 0.5,
    windowSec: 900,
    latching: false,
    feeds: 'G5 15 min flow',
  },
  security_change: {
    priority: 'MEDIUM',
    title: 'Security change',
    levelLabel: 'GT score fall since admission',
    unit: 'pts',
    min: 5,
    max: 50,
    step: 5,
    windowSec: null,
    latching: false,
    feeds: 'token info',
  },
  concentration_rising: {
    priority: 'MEDIUM',
    title: 'Concentration rising',
    levelLabel: 'Top 10 holder share gained within 1 h',
    unit: 'pts',
    min: 2,
    max: 30,
    step: 1,
    windowSec: 3600,
    latching: false,
    feeds: 'top holders, token info',
  },
  drift: {
    priority: 'LOW',
    title: 'Drift',
    levelLabel: 'Price fall within 1 h',
    unit: '%',
    min: 3,
    max: 40,
    step: 1,
    windowSec: 3600,
    latching: false,
    feeds: 'G1 price',
  },
  cant_exit: {
    priority: 'LOW',
    title: "Can't exit cleanly",
    levelLabel: 'Your position as a share of the monitored pool',
    unit: '%',
    min: 1,
    max: 50,
    step: 1,
    windowSec: null,
    latching: false,
    feeds: 'G1 pool reserve, wallet balance',
  },
  leads_off: {
    priority: 'TECHNICAL',
    title: 'Leads off',
    levelLabel: 'Minutes without data',
    unit: 'min',
    min: 1,
    max: 15,
    step: 1,
    windowSec: null,
    latching: false,
    feeds: 'stream health',
  },
}

/** Defaults, not validated clinical claims. Users tune them per bed. */
export const DEFAULT_THRESHOLDS: Thresholds = {
  liquidity_arrest: { enabled: true, level: 50, delaySec: 15 },
  insider_dump: { enabled: true, level: 2, delaySec: 0 },
  crash: { enabled: true, level: 40, delaySec: 10 },
  haemorrhage: { enabled: true, level: 20, delaySec: 30 },
  sell_pressure: { enabled: true, level: 3, delaySec: 60 },
  security_change: { enabled: true, level: 20, delaySec: 0 },
  concentration_rising: { enabled: true, level: 10, delaySec: 0 },
  drift: { enabled: true, level: 10, delaySec: 60 },
  cant_exit: { enabled: true, level: 5, delaySec: 60 },
  leads_off: { enabled: true, level: 3, delaySec: 0 },
}

/** A condition clears once it recovers to this fraction of its alarm level. */
export const HYSTERESIS = 0.75

/** Crash also needs sells to be this share of 5 min volume. */
export const CRASH_SELL_SHARE = 0.8
/** Sell pressure also needs this many unique sellers per unique buyer. */
export const SELL_PRESSURE_SELLER_MULTIPLE = 2
/** And the selling must be at least this share of the monitored pool: a few small sells in a quiet pool are not pressure. */
export const SELL_PRESSURE_MIN_POOL_SHARE = 0.005
/** Insider dump also fires when insiders together sell this multiple of `level` in the window. */
export const INSIDER_CUMULATIVE_MULTIPLE = 2.5

export const SILENCE_MS = 2 * 60_000
/** An unacknowledged MEDIUM that gets worse sounds as HIGH after this long. */
export const ESCALATE_AFTER_MS = 10 * 60_000
export const ESCALATE_WORSENING = 1.25
/** Seeker tier: an unacknowledged HIGH pages the paired second device after this long. */
export const RAPID_RESPONSE_AFTER_MS = 60_000
/** An exit this soon after an alarm counts the alarm as acted on. */
export const ACTIONABLE_WINDOW_MS = 10 * 60_000

/** One number with its provenance, for the Bedside "sources" view. */
export interface Sourced<T> {
  value: T | null
  /** CoinGecko channel or endpoint path, e.g. "WS G1 OnchainSimpleTokenPrice". */
  source: string
  /** Unix ms. Null when we have never had a value. */
  at: number | null
}

export interface FlowWindow {
  buys: number
  sells: number
  buyers: number
  sellers: number
  buyUsd: number
  sellUsd: number
}

export interface SecurityFlags {
  mintAuthority: string | null
  freezeAuthority: string | null
  honeypot: boolean | null
  gtScore: number | null
}

export interface Vitals {
  price: Sourced<number>
  /** Percent, negative is down. Null until we have 5 min of data. */
  priceChange5m: number | null
  priceChange24h: Sourced<number>
  /** Top pool reserve, USD. Refreshes with trading: this is the bed's LIQ number. */
  reserveTop: Sourced<number>
  /** Reserve across all pools, USD. Refreshes every few minutes on the stream. */
  reserveTotal: Sourced<number>
  /** Change in the monitored pool's reserve, percent. */
  reserveChange5m: number | null
  flow5m: Sourced<FlowWindow>
  flow15m: Sourced<FlowWindow>
  /** Top 10 holders' share of supply, percent. */
  top10Pct: Sourced<number>
  security: Sourced<SecurityFlags>
  holderCount: Sourced<number>
  /** Percent of supply sold by watched insider wallets in the last 10 min. */
  insiderSold10mPct: Sourced<number>
  insiderWatch: boolean
  insiderCount: number
}

export interface Evidence {
  label: string
  value: string
  source: string
  at: number | null
}

export type AlarmPhase =
  /** Sounding. */
  | 'active'
  /** User acknowledged; condition still true. Quiet until it clears and comes back. */
  | 'acknowledged'
  /** Condition cleared but a latching alarm waits for acknowledgement. */
  | 'latched'
  /** Over. */
  | 'ended'

export interface Alarm {
  id: string
  bedId: string
  mint: string
  symbol: string
  kind: AlarmKind
  /** What it was raised as. */
  priority: Priority
  /** What it sounds as now (MEDIUM can escalate to HIGH). */
  soundAs: Priority
  label: DataLabel
  phase: AlarmPhase
  title: string
  /** One plain sentence: what happened, with the numbers. */
  explanation: string
  evidence: Evidence[]
  raisedAt: number
  conditionClearedAt: number | null
  acknowledgedAt: number | null
  silencedUntil: number | null
  escalatedAt: number | null
  endedAt: number | null
  /** Set when the user exits this position within ACTIONABLE_WINDOW_MS. */
  exitedAt: number | null
  /** For REPLAY: when the recorded event really happened. */
  recordedAt: number | null
}

export type BedStatus = 'stable' | 'low' | 'medium' | 'high' | 'technical' | 'warming'

export interface Position {
  /** Whole tokens. */
  amount: number
  /** Smallest units, as a string, for the exit quote. */
  rawAmount: string
  valueUsd: number | null
  /** Percent of the monitored pool's reserve. */
  poolSharePct: number | null
}

export interface Bed {
  id: string
  mint: string
  symbol: string
  name: string | null
  imageUrl: string | null
  decimals: number
  pool: string | null
  label: DataLabel
  /** REPLAY only: the date the stream was recorded. */
  recordedAt: number | null
  admittedAt: number
  status: BedStatus
  vitals: Vitals
  position: Position | null
  thresholds: Thresholds
  alarms: Alarm[]
  /** Flags present at admission. They colour the bed but do not alarm: alarms mean change. */
  admissionNotes: string[]
}

/** One point per PULSE_MS on each waveform. */
export const PULSE_MS = 5_000
export const WAVEFORM_POINTS = 180

export interface Waveforms {
  /** Unix ms of the last point. Points run backwards from here, PULSE_MS apart. */
  endAt: number
  price: (number | null)[]
  reserve: (number | null)[]
  /** Net buy minus sell volume over 5 min, USD. */
  flow: (number | null)[]
}

export interface Holding {
  mint: string
  symbol: string
  name: string | null
  imageUrl: string | null
  decimals: number
  amount: number
  rawAmount: string
  priceUsd: number | null
  valueUsd: number | null
  reserveUsd: number | null
  /** False when CoinGecko has no pool for it, so there is nothing to monitor. */
  monitorable: boolean
  monitored: boolean
}

export type Tier = 'standard' | 'seeker'

export interface Session {
  token: string
  wallet: string | null
  /** Read-only address being observed, when not signed in. */
  observing: string | null
  tier: Tier
  tierReason: string
  bedLimit: number
  insiderWatch: boolean
}

export interface StreamHealth {
  connected: boolean
  /** Unix ms of the last data frame from CoinGecko. */
  lastDataAt: number | null
  downSince: number | null
}

/** Server to app, over the live socket. */
export type ServerEvent =
  | { type: 'hello'; beds: Bed[]; waveforms: Record<string, Waveforms>; stream: StreamHealth; serverTime: number }
  | { type: 'bed'; bed: Bed }
  | { type: 'bed_removed'; bedId: string }
  | { type: 'pulse'; at: number; points: Record<string, { price: number | null; reserve: number | null; flow: number | null }> }
  | { type: 'alarm'; alarm: Alarm; event: AlarmEventKind }
  | { type: 'stream'; stream: StreamHealth }

export type AlarmEventKind = 'raised' | 'escalated' | 'reminder' | 'cleared' | 'acknowledged' | 'silenced' | 'ended' | 'rapid_response'

/** FCM data payload. All values are strings, as FCM requires. */
export interface PushPayload {
  type: 'alarm'
  event: AlarmEventKind
  alarmId: string
  bedId: string
  mint: string
  symbol: string
  kind: AlarmKind
  soundAs: Priority
  label: DataLabel
  title: string
  explanation: string
  raisedAt: string
}

export interface ExitQuote {
  requestId: string
  /** Base64 unsigned transaction. */
  transaction: string
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  outUsdc: number
  /** USD per token implied by the quote. */
  impliedPrice: number | null
  marketPrice: Sourced<number>
  /** Percent. Negative means the quote is below CoinGecko's price. */
  gapPct: number | null
  priceImpactPct: number | null
  router: string | null
  /** Unix ms. Refetch after this. */
  expiresAt: number
  fetchedAt: number
}

export interface ExitResult {
  status: 'Success' | 'Failed'
  signature: string | null
  error: string | null
  outUsdc: number | null
}

export interface BurdenRow {
  bedId: string | null
  mint: string
  symbol: string
  alarms: number
  alarmsPerDay: number
  acknowledgedPct: number
  /** Share of alarms followed by an exit within 10 min. */
  actionablePct: number
  /** Threshold crossings that never alarmed because they did not outlast the delay. */
  filteredByDelay: number
  byKind: Partial<Record<AlarmKind, { alarms: number; acknowledged: number; actionable: number }>>
  suggestion: BurdenSuggestion | null
}

export interface BurdenSuggestion {
  kind: AlarmKind
  text: string
  level: number
}

export interface BurdenReport {
  /** The first alarm counted, or the start of the window when there are none. */
  since: number
  days: number
  /** How long the counted alarms span. Under a day, a daily rate would be an extrapolation. */
  observedMs: number
  totals: { alarms: number; alarmsPerDay: number; acknowledgedPct: number; actionablePct: number; filteredByDelay: number }
  rows: BurdenRow[]
}

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SOL_MINT = 'So11111111111111111111111111111111111111112'
export const SKR_MINT = 'SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3'

export const ATTRIBUTION = {
  text: 'On-chain data provided by GeckoTerminal',
  powered: 'Powered by CoinGecko API',
  url: 'https://www.coingecko.com/en/api',
} as const

export const SOURCE = {
  g1: 'WS G1 OnchainSimpleTokenPrice',
  g2: 'WS G2 OnchainTrade',
  g5: 'WS G5 OnchainPoolStats',
  info: 'GET /onchain/networks/solana/tokens/{address}/info',
  holders: 'GET /onchain/networks/solana/tokens/{address}/top_holders',
  multi: 'GET /onchain/networks/solana/tokens/multi/{addresses}',
  rpc: 'Solana RPC getTokenAccountsByOwner',
  replay: 'Recorded stream, replayed',
  drill: 'Synthetic drill',
} as const
