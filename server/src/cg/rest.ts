import type { Consumer, CreditGovernor } from '../stream/governor.js'

export const CG_BASE = 'https://pro-api.coingecko.com/api/v3'
export const NETWORK = 'solana'
/** tokens/multi accepts up to 50 addresses per call on Analyst and above. */
export const MULTI_LIMIT = 50

/** A REST answer plus where and when it came from, so the app can show sources. */
export interface Fetched<T> {
  data: T
  /** Path only. The key and host never leave the server. */
  source: string
  fetchedAt: number
}

export class CgHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    body: string,
  ) {
    super(`CoinGecko ${status} on ${path}: ${body.slice(0, 200)}`)
  }
}

export interface TokenSummary {
  address: string
  name: string | null
  symbol: string | null
  decimals: number | null
  imageUrl: string | null
  priceUsd: number | null
  totalReserveUsd: number | null
  /** Supply in whole tokens. */
  supply: number | null
  /** The pool CoinGecko lists first for this token. Its stream reports this one's reserve. */
  topPool: PoolSummary | null
  /** Set when we monitor a different pool because the listed one is no place to watch. See pool-choice.ts. */
  monitorPool?: PoolSummary | null
}

export interface PoolSummary {
  address: string
  name: string | null
  reserveUsd: number | null
  createdAt: string | null
  baseToken: string | null
  quoteToken: string | null
  /** Trades in the last 5 minutes. Only on pool list endpoints. */
  trades5m?: number
}

export interface TokenInfo {
  address: string
  symbol: string | null
  name: string | null
  imageUrl: string | null
  /** 'no' means renounced. Anything else means someone can still mint. */
  mintAuthority: string | null
  freezeAuthority: string | null
  /** true, false, or null when GeckoTerminal does not know. */
  honeypot: boolean | null
  gtScore: number | null
  holderCount: number | null
  top10Pct: number | null
  developerAddress: string | null
  developerHoldingPct: number | null
  launchpadCompleted: boolean | null
}

export interface Holder {
  rank: number
  address: string
  label: string | null
  pct: number | null
}

type FetchLike = typeof fetch

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
const stripNetwork = (id: unknown): string | null => {
  const s = str(id)
  if (!s) return null
  const cut = s.indexOf('_')
  return cut === -1 ? s : s.slice(cut + 1)
}

const poolSummary = (p: RawPool): PoolSummary => ({
  address: p.attributes.address,
  name: str(p.attributes.name),
  reserveUsd: num(p.attributes.reserve_in_usd),
  createdAt: str(p.attributes.pool_created_at),
  baseToken: stripNetwork(p.relationships?.base_token?.data?.id),
  quoteToken: stripNetwork(p.relationships?.quote_token?.data?.id),
})

export class CgRest {
  private queue: Promise<unknown> = Promise.resolve()
  private lastCallAt = 0

  constructor(
    private readonly apiKey: string,
    private readonly governor: CreditGovernor,
    private readonly fetchImpl: FetchLike = fetch,
    /** 500 RPM allowed. We stay near 300. */
    private readonly minGapMs = 200,
  ) {}

  private async get<T>(path: string, consumer: Consumer): Promise<Fetched<T>> {
    const run = async (): Promise<Fetched<T>> => {
      const wait = this.lastCallAt + this.minGapMs - Date.now()
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      this.lastCallAt = Date.now()
      this.governor.recordRest(consumer)
      const res = await this.fetchImpl(`${CG_BASE}${path}`, {
        headers: { 'x-cg-pro-api-key': this.apiKey, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new CgHttpError(res.status, path, await res.text())
      return { data: (await res.json()) as T, source: path, fetchedAt: Date.now() }
    }
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** Price, reserve, supply and top pool for up to 50 mints per call. */
  async tokens(addresses: string[], consumer: Consumer = 'beds'): Promise<Fetched<TokenSummary[]>> {
    const out: TokenSummary[] = []
    let source = ''
    let fetchedAt = Date.now()
    for (let i = 0; i < addresses.length; i += MULTI_LIMIT) {
      const chunk = addresses.slice(i, i + MULTI_LIMIT)
      const path = `/onchain/networks/${NETWORK}/tokens/multi/${chunk.join(',')}?include=top_pools`
      const res = await this.get<RawMulti>(path, consumer)
      source = `/onchain/networks/${NETWORK}/tokens/multi/{addresses}?include=top_pools`
      fetchedAt = res.fetchedAt
      const pools = new Map<string, RawPool>()
      for (const p of res.data.included ?? []) if (p.type === 'pool') pools.set(p.id, p)
      for (const t of res.data.data ?? []) {
        const a = t.attributes
        const topId = t.relationships?.top_pools?.data?.[0]?.id
        const top = topId ? pools.get(topId) : undefined
        out.push({
          address: a.address,
          name: str(a.name),
          symbol: str(a.symbol),
          decimals: num(a.decimals),
          imageUrl: str(a.image_url),
          priceUsd: num(a.price_usd),
          totalReserveUsd: num(a.total_reserve_in_usd),
          supply: num(a.normalized_total_supply),
          topPool: top ? poolSummary(top) : null,
        })
      }
    }
    return { data: out, source, fetchedAt }
  }

  async tokenInfo(address: string, consumer: Consumer = 'beds'): Promise<Fetched<TokenInfo>> {
    const res = await this.get<{ data: { attributes: RawInfo } }>(
      `/onchain/networks/${NETWORK}/tokens/${address}/info`,
      consumer,
    )
    const a = res.data.data.attributes
    const honeypot = a.is_honeypot === true || a.is_honeypot === 'yes' ? true : a.is_honeypot === false || a.is_honeypot === 'no' ? false : null
    return {
      data: {
        address,
        symbol: str(a.symbol),
        name: str(a.name),
        imageUrl: str(a.image_url),
        mintAuthority: str(a.mint_authority),
        freezeAuthority: str(a.freeze_authority),
        honeypot,
        gtScore: num(a.gt_score),
        holderCount: num(a.holders?.count),
        top10Pct: num(a.holders?.distribution_percentage?.top_10),
        developerAddress: str(a.developer_address),
        developerHoldingPct: num(a.developer_holding_percentage),
        launchpadCompleted: a.launchpad_details ? a.launchpad_details.completed === true : null,
      },
      source: `/onchain/networks/${NETWORK}/tokens/{address}/info`,
      fetchedAt: res.fetchedAt,
    }
  }

  /** Solana caps this at 40 holders. */
  async topHolders(address: string, consumer: Consumer = 'beds'): Promise<Fetched<Holder[]>> {
    const res = await this.get<{ data: { attributes: { holders?: RawHolder[] } } }>(
      `/onchain/networks/${NETWORK}/tokens/${address}/top_holders?holders=40`,
      consumer,
    )
    const holders = (res.data.data.attributes.holders ?? []).map((h) => ({
      rank: h.rank,
      address: h.address,
      label: str(h.label),
      pct: num(h.percentage),
    }))
    return {
      data: holders,
      source: `/onchain/networks/${NETWORK}/tokens/{address}/top_holders?holders=40`,
      fetchedAt: res.fetchedAt,
    }
  }

  /** One-minute closes for a pool, oldest first, priced in USD for `mint`. */
  async minuteCloses(pool: string, mint: string, minutes = 60, consumer: Consumer = 'beds'): Promise<Fetched<{ t: number; close: number }[]>> {
    const res = await this.get<{ data: { attributes: { ohlcv_list?: number[][] } } }>(
      `/onchain/networks/${NETWORK}/pools/${pool}/ohlcv/minute?aggregate=1&limit=${minutes}&currency=usd&token=${mint}`,
      consumer,
    )
    const closes = (res.data.data.attributes.ohlcv_list ?? [])
      .map((row) => ({ t: (row[0] ?? 0) * 1_000, close: row[4] ?? Number.NaN }))
      .filter((p) => Number.isFinite(p.close) && p.t > 0)
      .sort((a, b) => a.t - b.t)
    return { data: closes, source: `/onchain/networks/${NETWORK}/pools/{pool}/ohlcv/minute`, fetchedAt: res.fetchedAt }
  }

  /** The pools trading hardest over the last 5 minutes, 20 per page. */
  async trendingPools(page = 1, consumer: Consumer = 'recorder'): Promise<Fetched<PoolSummary[]>> {
    const res = await this.get<{ data: RawPool[] }>(
      `/onchain/networks/${NETWORK}/trending_pools?duration=5m&page=${page}`,
      consumer,
    )
    const pools = res.data.data.map((p) => {
      const m5 = p.attributes.transactions?.m5
      return { ...poolSummary(p), trades5m: (m5?.buys ?? 0) + (m5?.sells ?? 0) }
    })
    return { data: pools, source: `/onchain/networks/${NETWORK}/trending_pools?duration=5m`, fetchedAt: res.fetchedAt }
  }

  /** A token's pools, 20 at most, in CoinGecko's order: a blend of liquidity and 24 hour volume. */
  async tokenPools(address: string, consumer: Consumer = 'beds'): Promise<Fetched<PoolSummary[]>> {
    const res = await this.get<{ data?: RawPool[] }>(
      `/onchain/networks/${NETWORK}/tokens/${address}/pools?sort=h24_volume_usd_liquidity_desc&page=1`,
      consumer,
    )
    return {
      data: (res.data.data ?? []).map(poolSummary),
      source: `/onchain/networks/${NETWORK}/tokens/{address}/pools`,
      fetchedAt: res.fetchedAt,
    }
  }

  /** Current figures for up to 50 pools per call. Pools CoinGecko does not know are left out. */
  async pools(addresses: string[], consumer: Consumer = 'beds'): Promise<Fetched<PoolSummary[]>> {
    const out: PoolSummary[] = []
    let fetchedAt = Date.now()
    for (let i = 0; i < addresses.length; i += MULTI_LIMIT) {
      const chunk = addresses.slice(i, i + MULTI_LIMIT)
      const res = await this.get<{ data?: RawPool[] }>(`/onchain/networks/${NETWORK}/pools/multi/${chunk.join(',')}`, consumer)
      fetchedAt = res.fetchedAt
      out.push(...(res.data.data ?? []).map(poolSummary))
    }
    return { data: out, source: `/onchain/networks/${NETWORK}/pools/multi/{addresses}`, fetchedAt }
  }
}

interface RawPool {
  id: string
  type: string
  attributes: {
    address: string
    name?: string
    reserve_in_usd?: string
    pool_created_at?: string
    transactions?: { m5?: { buys?: number; sells?: number } }
  }
  relationships?: { base_token?: { data?: { id?: string } }; quote_token?: { data?: { id?: string } } }
}
interface RawMulti {
  data?: {
    attributes: {
      address: string
      name?: string
      symbol?: string
      decimals?: number
      image_url?: string
      price_usd?: string
      total_reserve_in_usd?: string
      normalized_total_supply?: string
    }
    relationships?: { top_pools?: { data?: { id: string }[] } }
  }[]
  included?: RawPool[]
}
interface RawInfo {
  symbol?: string
  name?: string
  image_url?: string
  mint_authority?: string | null
  freeze_authority?: string | null
  is_honeypot?: boolean | string | null
  gt_score?: number | null
  holders?: { count?: number; distribution_percentage?: { top_10?: string } }
  developer_address?: string | null
  developer_holding_percentage?: string | null
  launchpad_details?: { completed?: boolean } | null
}
interface RawHolder {
  rank: number
  address: string
  label?: string | null
  percentage?: string
}
