import { API_URL } from './config'
import type {
  Alarm,
  Bed,
  BurdenReport,
  ExitQuote,
  ExitResult,
  Holding,
  Priority,
  ServerEvent,
  Session,
  Thresholds,
} from './protocol'

/** A failure the user can do something about. `message` is written to be shown as is. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }

  get expired() {
    return this.status === 401
  }
}

export interface SignInInput {
  domain: string
  uri: string
  statement: string
  version: string
  chainId: string
  nonce: string
  issuedAt: string
  expirationTime: string
}

export interface ReplayClip {
  id: string
  symbol: string
  recordedAt: number
  durationSec: number
  description: string
  startAtSec: number
}

async function request<T>(method: string, path: string, token?: string | null, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError('Cannot reach the Telemetry server. Check your connection and try again.', 0)
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null
  if (!res.ok) throw new ApiError(json?.error ?? `The server answered ${res.status}. Try again.`, res.status)
  return json as T
}

export const api = {
  nonce: () => request<SignInInput>('POST', '/auth/siws/nonce'),
  verify: (payload: { address: string; signedMessage: string; signature: string }) =>
    request<Session>('POST', '/auth/siws/verify', null, payload),
  observe: (address: string) => request<Session>('POST', '/auth/observe', null, { address }),
  session: (token: string) => request<Session>('GET', '/session', token),
  signOut: (token: string) => request<{ ok: true }>('DELETE', '/session', token),
  pushToken: (token: string, pushToken: string) =>
    request<{ ok: true; pushEnabled: boolean }>('POST', '/session/push-token', token, { token: pushToken }),
  pairCode: (token: string) => request<{ code: string; expiresAt: number }>('POST', '/session/pair-code', token),
  pair: (code: string, pushToken: string) =>
    request<{ wallet: string | null }>('POST', '/session/pair', null, { code, pushToken }),

  holdings: (token: string) =>
    request<{ holdings: Holding[]; source: string; fetchedAt: number }>('GET', '/holdings', token),
  beds: (token: string) => request<Extract<ServerEvent, { type: 'hello' }>>('GET', '/beds', token),
  admit: (token: string, mint: string) => request<Bed>('POST', '/beds', token, { mint }),
  discharge: (token: string, bedId: string) => request<{ ok: true }>('DELETE', `/beds/${bedId}`, token),
  thresholds: (token: string, bedId: string, thresholds: Partial<Thresholds>) =>
    request<Bed>('PUT', `/beds/${bedId}/thresholds`, token, thresholds),

  acknowledge: (token: string, alarmId: string) =>
    request<{ ok: true }>('POST', `/alarms/${encodeURIComponent(alarmId)}/ack`, token),
  silence: (token: string, alarmId: string) =>
    request<{ ok: true }>('POST', `/alarms/${encodeURIComponent(alarmId)}/silence`, token),
  history: (token: string) => request<{ alarms: Alarm[] }>('GET', '/alarms/history', token),
  burden: (token: string) => request<BurdenReport>('GET', '/report/burden', token),

  quote: (token: string, mint: string, percent: 25 | 50 | 100, selfSend: boolean) =>
    request<ExitQuote>('POST', '/exit/quote', token, { mint, percent, selfSend }),
  execute: (token: string, mint: string, signedTransaction: string, requestId: string) =>
    request<ExitResult>('POST', '/exit/execute', token, { mint, signedTransaction, requestId }),
  sent: (token: string, mint: string, signature: string) =>
    request<{ ok: true }>('POST', '/exit/sent', token, { mint, signature }),

  drill: (token: string, priority: Priority, bedId?: string) =>
    request<Alarm>('POST', '/drill', token, { priority, bedId }),
  clips: () => request<{ clips: ReplayClip[] }>('GET', '/replay/clips'),
  replay: (token: string, clipId: string) =>
    request<{ bedId: string; durationSec: number }>('POST', '/replay', token, { clipId }),

  health: () => request<{ ok: boolean; push: boolean; stream: { connected: boolean } }>('GET', '/health'),
}
