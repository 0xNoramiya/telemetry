import bs58 from 'bs58'
import nacl from 'tweetnacl'
import { describe, expect, it } from 'vitest'
import { parseSignInMessage, Siws, type SignInInput } from '../src/auth/siws.js'

const URL_ = 'https://telemetry.example'

/** What a wallet signs for Sign-In With Solana: the EIP-4361 layout. */
const messageFor = (input: SignInInput, address: string, domain = input.domain) =>
  [
    `${domain} wants you to sign in with your Solana account:`,
    address,
    '',
    input.statement,
    '',
    `URI: ${input.uri}`,
    `Version: ${input.version}`,
    `Chain ID: ${input.chainId}`,
    `Nonce: ${input.nonce}`,
    `Issued At: ${input.issuedAt}`,
    `Expiration Time: ${input.expirationTime}`,
  ].join('\n')

function sign(input: SignInInput, keys = nacl.sign.keyPair(), domain?: string) {
  const address = bs58.encode(keys.publicKey)
  const message = Buffer.from(messageFor(input, address, domain), 'utf8')
  return {
    address,
    signedMessage: message.toString('base64'),
    signature: Buffer.from(nacl.sign.detached(message, keys.secretKey)).toString('base64'),
  }
}

describe('Sign-In With Solana', () => {
  it('accepts a message signed by the wallet it names', () => {
    const siws = new Siws(URL_)
    const output = sign(siws.issue())
    expect(siws.verify(output)).toEqual({ ok: true, address: output.address })
  })

  it('burns the nonce, so a captured sign-in cannot be replayed', () => {
    const siws = new Siws(URL_)
    const output = sign(siws.issue())
    expect(siws.verify(output).ok).toBe(true)
    expect(siws.verify(output)).toEqual({ ok: false, reason: 'Unknown or already used nonce.' })
  })

  it('rejects a signature made by a different key', () => {
    const siws = new Siws(URL_)
    const input = siws.issue()
    const honest = sign(input)
    const thief = nacl.sign.keyPair()
    const message = Buffer.from(honest.signedMessage, 'base64')
    const forged = { ...honest, signature: Buffer.from(nacl.sign.detached(message, thief.secretKey)).toString('base64') }
    expect(siws.verify(forged)).toEqual({ ok: false, reason: 'Signature does not match the wallet.' })
  })

  it('rejects a message signed for another site', () => {
    const siws = new Siws(URL_)
    const result = siws.verify(sign(siws.issue(), undefined, 'phish.example'))
    expect(result).toEqual({ ok: false, reason: 'Signed for phish.example, expected telemetry.example.' })
  })

  it('rejects a nonce it never issued, and one that has expired', () => {
    let now = 1_800_000_000_000
    const siws = new Siws(URL_, () => now)
    const other = new Siws(URL_, () => now)
    expect(siws.verify(sign(other.issue())).ok).toBe(false)

    const output = sign(siws.issue())
    now += 5 * 60_000 + 1
    expect(siws.verify(output)).toEqual({ ok: false, reason: 'The sign-in request expired. Try again.' })
  })

  it('rejects junk without throwing', () => {
    const siws = new Siws(URL_)
    expect(siws.verify({ address: 'not-base58-0OIl', signedMessage: 'x', signature: 'y' }).ok).toBe(false)
    expect(parseSignInMessage('Sign this to win a prize')).toBeNull()
  })
})
