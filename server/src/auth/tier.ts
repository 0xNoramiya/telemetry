import { getSeekerGenesisTokens } from '@solana-mobile/skr-genesis-token'
import { address, createSolanaRpc } from '@solana/kit'
import { SKR_MINT, type Tier } from '../protocol.js'
import { toUi, type Balance } from '../rpc/solana.js'

/** Hold at least this much SKR for Seeker tier without a Genesis Token. */
export const SKR_TIER_MINIMUM = 1_000

export interface TierResult {
  tier: Tier
  reason: string
  hasGenesisToken: boolean
  skr: number
}

export const TIER_LIMITS: Record<Tier, { beds: number; insiderWatch: boolean; rapidResponse: boolean }> = {
  standard: { beds: 5, insiderWatch: false, rapidResponse: false },
  // "Unlimited" to the user; bounded by the 100 subscriptions a socket channel allows.
  seeker: { beds: 40, insiderWatch: true, rapidResponse: true },
}

/**
 * Seeker tier = the wallet holds a Seeker Genesis Token, or enough SKR.
 * Only ever called for a wallet that has proved ownership with SIWS.
 */
export async function checkTier(rpcUrl: string, wallet: string, balances: Balance[]): Promise<TierResult> {
  const skrBalance = balances.find((b) => b.mint === SKR_MINT)
  const skr = skrBalance ? toUi(skrBalance.raw, skrBalance.decimals) : 0

  let hasGenesisToken = false
  try {
    const tokens = await getSeekerGenesisTokens(createSolanaRpc(rpcUrl), address(wallet))
    hasGenesisToken = tokens.length > 0
  } catch {
    // An RPC failure must not lock a holder out of the app; they keep standard tier for now.
  }

  if (hasGenesisToken) return { tier: 'seeker', reason: 'Seeker Genesis Token verified', hasGenesisToken, skr }
  if (skr >= SKR_TIER_MINIMUM) return { tier: 'seeker', reason: `Holds ${Math.floor(skr).toLocaleString('en-US')} SKR`, hasGenesisToken, skr }
  return {
    tier: 'standard',
    reason: `No Seeker Genesis Token, and under ${SKR_TIER_MINIMUM.toLocaleString('en-US')} SKR`,
    hasGenesisToken,
    skr,
  }
}
