import { randomBytes } from 'node:crypto'
import bs58 from 'bs58'
import nacl from 'tweetnacl'

export interface SignInInput {
  domain: string
  uri: string
  statement: string
  version: '1'
  chainId: string
  nonce: string
  issuedAt: string
  expirationTime: string
}

export interface SignInOutput {
  /** Base58 address the wallet says it signed with. */
  address: string
  /** Base64. The exact bytes the wallet signed. */
  signedMessage: string
  /** Base64. */
  signature: string
}

export type VerifyResult = { ok: true; address: string } | { ok: false; reason: string }

const NONCE_TTL_MS = 5 * 60_000
const STATEMENT = 'Sign in to Telemetry to monitor this wallet. This does not move funds.'

/**
 * Sign-In With Solana, server side: issue a one-time nonce, then check that
 * the wallet signed a message for our domain carrying that nonce.
 */
export class Siws {
  private readonly nonces = new Map<string, number>()

  constructor(
    private readonly publicUrl: string,
    private readonly now: () => number = Date.now,
  ) {}

  get domain() {
    return new URL(this.publicUrl).host
  }

  issue(): SignInInput {
    const now = this.now()
    for (const [nonce, expires] of this.nonces) if (expires < now) this.nonces.delete(nonce)
    const nonce = randomBytes(16).toString('hex')
    this.nonces.set(nonce, now + NONCE_TTL_MS)
    return {
      domain: this.domain,
      uri: this.publicUrl,
      statement: STATEMENT,
      version: '1',
      chainId: 'solana:mainnet',
      nonce,
      issuedAt: new Date(now).toISOString(),
      expirationTime: new Date(now + NONCE_TTL_MS).toISOString(),
    }
  }

  verify(output: SignInOutput): VerifyResult {
    let message: Uint8Array
    let signature: Uint8Array
    let publicKey: Uint8Array
    try {
      message = Buffer.from(output.signedMessage, 'base64')
      signature = Buffer.from(output.signature, 'base64')
      publicKey = bs58.decode(output.address)
    } catch {
      return { ok: false, reason: 'Malformed sign-in payload.' }
    }
    if (publicKey.length !== 32 || signature.length !== 64) return { ok: false, reason: 'Malformed key or signature.' }

    const parsed = parseSignInMessage(Buffer.from(message).toString('utf8'))
    if (!parsed) return { ok: false, reason: 'The signed message is not a sign-in message.' }
    if (parsed.domain !== this.domain) return { ok: false, reason: `Signed for ${parsed.domain}, expected ${this.domain}.` }
    if (parsed.address !== output.address) return { ok: false, reason: 'The message names a different wallet.' }

    const expires = parsed.nonce ? this.nonces.get(parsed.nonce) : undefined
    if (!parsed.nonce || expires === undefined) return { ok: false, reason: 'Unknown or already used nonce.' }
    // Burn the nonce whatever happens next, so a captured message cannot be replayed.
    this.nonces.delete(parsed.nonce)
    if (expires < this.now()) return { ok: false, reason: 'The sign-in request expired. Try again.' }

    if (!nacl.sign.detached.verify(message, signature, publicKey)) return { ok: false, reason: 'Signature does not match the wallet.' }
    return { ok: true, address: output.address }
  }
}

/** Pulls the fields we check out of a Sign-In With Solana message (EIP-4361 layout). */
export function parseSignInMessage(text: string): { domain: string; address: string; nonce: string | null } | null {
  const header = /^(?<domain>[^\s]+) wants you to sign in with your Solana account:\n(?<address>[1-9A-HJ-NP-Za-km-z]{32,44})(?:\n|$)/.exec(text)
  if (!header?.groups) return null
  const nonce = /^Nonce: (?<nonce>[A-Za-z0-9]{8,})$/m.exec(text)?.groups?.nonce ?? null
  return { domain: header.groups.domain!, address: header.groups.address!, nonce }
}
