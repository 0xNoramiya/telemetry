// Wire shapes for the CoinGecko onchain WebSocket channels we use.
// Any field can be null and keys arrive in any order, so everything past the
// channel discriminator is optional.

export interface G1Message {
  c: 'G1'
  n: string
  ta: string
  /** USD price */
  p?: number | null
  /** 24h change, percent */
  pp?: number | null
  m?: number | null
  v?: number | null
  /** reserve of the top pool, USD */
  r?: number | null
  /** reserve across all pools, USD */
  tr?: number | null
  /** top pool address */
  pa?: string | null
  /** unix seconds */
  t?: number | null
}

export interface TradeMessage {
  c: 'G2'
  n: string
  pa: string
  tx?: string | null
  /** transaction sender */
  txf?: string | null
  bn?: number | null
  ty?: 'b' | 's' | null
  /** base token amount */
  to?: number | null
  /** quote token amount */
  toq?: number | null
  /** USD volume */
  vo?: number | null
  pc?: number | null
  pu?: number | null
  /** unix milliseconds */
  t?: number | null
}

export interface NewTokenMessage {
  c: 'G4'
  ty: 'launchpad_new' | 'launchpad_graduated' | 'dex_new'
  n: string
  ta: string
  tn?: string | null
  tsy?: string | null
  pa?: string | null
  fpa?: string | null
  t?: number | null
}

export interface PoolWindow {
  b?: number | null
  s?: number | null
  by?: number | null
  sl?: number | null
  bvo?: number | null
  svo?: number | null
}

export interface PoolStatsMessage {
  c: 'G5'
  n: string
  pa: string
  m5?: PoolWindow | null
  m15?: PoolWindow | null
  m30?: PoolWindow | null
  h1?: PoolWindow | null
  h6?: PoolWindow | null
  h24?: PoolWindow | null
  /** unix seconds */
  t?: number | null
}

export type DataMessage = G1Message | TradeMessage | NewTokenMessage | PoolStatsMessage
export type ChannelCode = DataMessage['c']

export const CHANNEL_NAME = {
  G1: 'OnchainSimpleTokenPrice',
  G2: 'OnchainTrade',
  G4: 'OnchainNewToken',
  G5: 'OnchainPoolStats',
} as const satisfies Record<ChannelCode, string>

export function isDataMessage(m: unknown): m is DataMessage {
  if (typeof m !== 'object' || m === null) return false
  const c = (m as { c?: unknown }).c
  return c === 'G1' || c === 'G2' || c === 'G4' || c === 'G5'
}

/** The subscription a data message belongs to, e.g. `solana:<address>`. */
export function subscriptionKey(m: DataMessage): string {
  switch (m.c) {
    case 'G1':
      return `${m.n}:${m.ta}`
    case 'G2':
    case 'G5':
      return `${m.n}:${m.pa}`
    case 'G4':
      return m.n
  }
}
