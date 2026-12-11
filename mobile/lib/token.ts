import * as SecureStore from 'expo-secure-store'
import type { Session } from './protocol'

const KEY = 'telemetry.session'

/**
 * The session lives in the Android Keystore-backed secure store. It is a
 * bearer token for our own server and nothing else: no wallet key, no API key.
 */
export async function readStoredSession(): Promise<Session | null> {
  const raw = await SecureStore.getItemAsync(KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Session
    return typeof parsed.token === 'string' ? parsed : null
  } catch {
    return null
  }
}

export const writeStoredSession = (session: Session) => SecureStore.setItemAsync(KEY, JSON.stringify(session))
export const clearStoredSession = () => SecureStore.deleteItemAsync(KEY)

/** For code that runs with no UI: notification actions pressed from the lock screen. */
export const readStoredToken = async () => (await readStoredSession())?.token ?? null
