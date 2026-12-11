import { SeekerConnect, SeekerConnectError, type StoredAuthorization } from '@solana-mobile/seeker-connect-react-native'
import { fromByteArray, toByteArray } from 'react-native-quick-base64'
import { api, type SignInInput } from './api'
import { APP_IDENTITY, CHAIN } from './config'
import type { Session } from './protocol'

let configured: Promise<void> | null = null

/** Seeker Connect speaks Mobile Wallet Adapter to whichever wallet the device has. */
function seeker() {
  configured ??= SeekerConnect.configure({ chain: CHAIN, identity: APP_IDENTITY })
  return configured.then(() => SeekerConnect)
}

/** A wallet failure, worded for the person holding the phone. */
export function walletMessage(error: unknown): string {
  if (error instanceof SeekerConnectError) {
    switch (error.code) {
      case 'no-wallet-found':
        return 'No Solana wallet found on this phone. Install one, or observe a wallet instead.'
      case 'authorization-declined':
      case 'request-declined':
      case 'cancelled':
        return 'Cancelled in the wallet. Nothing was signed.'
      case 'association-failed':
      case 'session-closed':
        return 'The wallet did not respond. Open it once, then try again.'
      default:
        return `The wallet reported a problem: ${error.message}`
    }
  }
  return error instanceof Error ? error.message : 'Something went wrong talking to the wallet.'
}

export const wasCancelled = (error: unknown) =>
  error instanceof SeekerConnectError &&
  ['authorization-declined', 'request-declined', 'cancelled'].includes(error.code)

/** 'certified' on a Seeker with its built-in wallet, 'other' with any MWA wallet installed, 'none' with no wallet at all. */
export async function walletAvailability() {
  try {
    return await (await seeker()).walletAvailability()
  } catch {
    return 'other' as const
  }
}

export async function restoreAuthorization(): Promise<StoredAuthorization | null> {
  return (await seeker()).restore()
}

/**
 * Sign-In With Solana: the server issues a nonce, the wallet signs a message
 * carrying it, the server checks the signature. Proves the user holds the
 * key without moving anything.
 */
export async function signInWithWallet(): Promise<Session> {
  const input: SignInInput = await api.nonce()
  const client = await seeker()
  const result = await client.signIn({
    domain: input.domain,
    uri: input.uri,
    statement: input.statement,
    version: input.version,
    chainId: input.chainId,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expirationTime: input.expirationTime,
  })
  return api.verify({
    address: result.address,
    signedMessage: fromByteArray(result.signedMessage),
    signature: fromByteArray(result.signature),
  })
}

export async function disconnectWallet() {
  await (await seeker()).disconnect().catch(() => undefined)
}

export type SignedExit = { path: 'execute'; signedTransaction: string } | { path: 'sent'; signature: Uint8Array }

/**
 * Whether the connected wallet will sign without sending. When it will, the
 * server hands the signed swap to Jupiter, which lands it. When it will not,
 * the wallet signs and sends in one step.
 */
export async function canSignOnly(): Promise<boolean> {
  const auth = await restoreAuthorization()
  if (!auth) return true
  const features = auth.capabilities.features
  // A wallet that lists its features and leaves `solana:signTransactions` out has dropped sign-only.
  // One that lists nothing is tried; the exit screen falls back if it refuses.
  if (features.length > 0 && !features.some((f) => /sign[-_]?transactions?$/i.test(f))) return false
  return true
}

export async function signExit(transactionBase64: string, signOnly: boolean): Promise<SignedExit> {
  const client = await seeker()
  const payload = toByteArray(transactionBase64)
  if (signOnly) {
    const [signed] = await client.signTransactions([payload])
    if (!signed) throw new Error('The wallet returned nothing to send.')
    return { path: 'execute', signedTransaction: fromByteArray(signed) }
  }
  const [signature] = await client.signAndSendTransactions([payload])
  if (!signature) throw new Error('The wallet did not return a signature.')
  return { path: 'sent', signature }
}
