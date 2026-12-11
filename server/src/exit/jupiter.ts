import { SOURCE, USDC_MINT, type ExitQuote, type ExitResult, type Sourced } from '../protocol.js'

const BASE = 'https://api.jup.ag/swap/v2'
const USDC_DECIMALS = 6
/** Jupiter's cached order outlives this, but the price does not. */
const QUOTE_TTL_MS = 20_000

interface OrderResponse {
  transaction?: string | null
  requestId?: string
  inAmount?: string
  outAmount?: string
  router?: string
  priceImpact?: number
  errorCode?: number
  errorMessage?: string
  error?: string
}

interface ExecuteResponse {
  status?: 'Success' | 'Failed'
  signature?: string
  error?: string
  code?: number
  outputAmountResult?: string
  totalOutputAmount?: string
}

export class ExitError extends Error {}

/**
 * Jupiter Swap API v2, proxied so the app never holds a key.
 *
 * We call /order with only the required parameters. Passing slippage or
 * router options switches Jupiter to manual mode and narrows routing, which
 * is the wrong trade when the user is trying to get out fast.
 */
export class JupiterExit {
  constructor(
    private readonly apiKey: string | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private headers(): Record<string, string> {
    return this.apiKey ? { 'x-api-key': this.apiKey } : {}
  }

  /**
   * @param amount smallest units of `mint`
   * @param market CoinGecko's price for the token, to compare the quote against
   */
  async quote(args: { mint: string; decimals: number; amount: bigint; taker: string; market: Sourced<number>; selfSend?: boolean }): Promise<ExitQuote> {
    if (args.mint === USDC_MINT) throw new ExitError('This position is already USDC.')
    if (args.amount <= 0n) throw new ExitError('Nothing to sell.')

    const query = new URLSearchParams({ inputMint: args.mint, outputMint: USDC_MINT, amount: args.amount.toString(), taker: args.taker })
    // An RFQ fill needs the market maker's signature, which is added at /execute.
    // A wallet that sends the transaction itself can only use routes that need no second signer.
    if (args.selfSend) query.set('excludeRouters', 'jupiterz')
    const res = await this.fetchImpl(`${BASE}/order?${query}`, { headers: this.headers(), signal: AbortSignal.timeout(15_000) })
    const body = (await res.json().catch(() => ({}))) as OrderResponse
    if (!res.ok) throw new ExitError(body.errorMessage ?? body.error ?? `Jupiter refused the order (HTTP ${res.status}).`)
    if (!body.transaction || !body.requestId || !body.outAmount) {
      throw new ExitError(body.errorMessage ?? 'No route to USDC for this token right now.')
    }

    const fetchedAt = this.now()
    const outUsdc = Number(body.outAmount) / 10 ** USDC_DECIMALS
    const tokens = Number(args.amount) / 10 ** args.decimals
    const impliedPrice = tokens > 0 ? outUsdc / tokens : null
    const marketPrice = args.market.value
    const gapPct = impliedPrice !== null && marketPrice ? (impliedPrice / marketPrice - 1) * 100 : null

    return {
      requestId: body.requestId,
      transaction: body.transaction,
      inputMint: args.mint,
      outputMint: USDC_MINT,
      inAmount: body.inAmount ?? args.amount.toString(),
      outAmount: body.outAmount,
      outUsdc,
      impliedPrice,
      marketPrice: args.market,
      gapPct,
      priceImpactPct: typeof body.priceImpact === 'number' ? body.priceImpact : null,
      router: body.router ?? null,
      expiresAt: fetchedAt + QUOTE_TTL_MS,
      fetchedAt,
    }
  }

  /** Hand the wallet-signed transaction to Jupiter, which lands it. */
  async execute(signedTransaction: string, requestId: string): Promise<ExitResult> {
    const res = await this.fetchImpl(`${BASE}/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.headers() },
      body: JSON.stringify({ signedTransaction, requestId }),
      signal: AbortSignal.timeout(45_000),
    })
    const body = (await res.json().catch(() => ({}))) as ExecuteResponse
    const out = body.outputAmountResult ?? body.totalOutputAmount
    if (body.status === 'Success') {
      return { status: 'Success', signature: body.signature ?? null, error: null, outUsdc: out ? Number(out) / 10 ** USDC_DECIMALS : null }
    }
    return {
      status: 'Failed',
      signature: body.signature ?? null,
      error: body.error ?? `Jupiter could not land the swap (code ${body.code ?? res.status}).`,
      outUsdc: null,
    }
  }
}

export const marketFromRest = (price: number | null, at: number): Sourced<number> => ({ value: price, source: SOURCE.multi, at })
