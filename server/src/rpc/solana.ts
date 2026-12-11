import { SOL_MINT } from '../protocol.js'

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
/** Left in the wallet when exiting SOL, so the swap can still pay its fee. */
export const SOL_FEE_RESERVE_LAMPORTS = 10_000_000n

export interface Balance {
  mint: string
  /** Smallest units. */
  raw: bigint
  decimals: number
  /** True for the wallet's lamports, reported under the wrapped SOL mint. */
  native: boolean
}

export const toUi = (raw: bigint, decimals: number) => Number(raw) / 10 ** decimals

interface ParsedTokenAccount {
  account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } } } }
}

export class SolanaRpc {
  private id = 0

  constructor(
    readonly url: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call<T>(method: string, params: unknown[]): Promise<T> {
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`RPC ${method} failed with HTTP ${res.status}`)
    const body = (await res.json()) as { result?: T; error?: { message: string } }
    if (body.error) throw new Error(`RPC ${method}: ${body.error.message}`)
    return body.result as T
  }

  /** Every non-zero balance: SOL, SPL Token and Token-2022, one row per mint. */
  async holdings(owner: string): Promise<Balance[]> {
    const tokenAccounts = (programId: string) =>
      this.call<{ value: ParsedTokenAccount[] }>('getTokenAccountsByOwner', [owner, { programId }, { encoding: 'jsonParsed' }])
    const [lamports, classic, token2022] = await Promise.all([
      this.call<{ value: number }>('getBalance', [owner]),
      tokenAccounts(TOKEN_PROGRAM),
      tokenAccounts(TOKEN_2022_PROGRAM),
    ])

    const byMint = new Map<string, Balance>()
    for (const { account } of [...classic.value, ...token2022.value]) {
      const info = account.data.parsed.info
      const raw = BigInt(info.tokenAmount.amount)
      if (raw === 0n) continue
      const held = byMint.get(info.mint)
      if (held) held.raw += raw
      else byMint.set(info.mint, { mint: info.mint, raw, decimals: info.tokenAmount.decimals, native: false })
    }

    const out = [...byMint.values()]
    if (lamports.value > 0) {
      // Wrapped SOL in a token account and native SOL are the same asset to the holder.
      const wrapped = byMint.get(SOL_MINT)
      if (wrapped) {
        wrapped.raw += BigInt(lamports.value)
        wrapped.native = true
      } else {
        out.unshift({ mint: SOL_MINT, raw: BigInt(lamports.value), decimals: 9, native: true })
      }
    }
    return out
  }
}
