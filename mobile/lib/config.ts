import Constants from 'expo-constants'

const extra = (Constants.expoConfig?.extra ?? {}) as { apiUrl?: string; identityUri?: string }

export const DEV_IDENTITY_URI = 'https://telemetry.invalid'

/**
 * The only address the app knows. CoinGecko, Jupiter, the RPC node and
 * Firebase admin are all reached through this server, so the APK holds no
 * API key of any kind.
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? extra.apiUrl ?? 'http://10.0.2.2:8787').replace(/\/$/, '')

export const LIVE_URL = `${API_URL.replace(/^http/, 'ws')}/beds/stream`

/**
 * What the wallet shows when it asks the user to approve. Mobile Wallet Adapter
 * insists on an https URI, and the wallet ends the session on anything else.
 * In production that is the server itself, which also serves the icon. A
 * development build talking to a plain-http server on the LAN has no https
 * origin to offer, so it presents a reserved placeholder (.invalid can never
 * be registered); set the server's PUBLIC_URL to the same value so the
 * sign-in message it issues names the domain the wallet is shown.
 */
const identityUri = (
  process.env.EXPO_PUBLIC_IDENTITY_URI ??
  extra.identityUri ??
  (API_URL.startsWith('https://') ? API_URL : DEV_IDENTITY_URI)
).replace(/\/$/, '')
export const APP_IDENTITY = { name: 'Telemetry', uri: identityUri, icon: 'icon.png' }

export const CHAIN = 'solana:mainnet'

export const explorerTx = (signature: string) => `https://solscan.io/tx/${signature}`
