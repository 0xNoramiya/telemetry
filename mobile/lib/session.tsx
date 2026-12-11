import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type PropsWithChildren,
} from 'react'
import { AppState } from 'react-native'
import { api, ApiError } from './api'
import { LIVE_URL } from './config'
import { LiveStore, type LiveState } from './live-store'
import type { Alarm, Bed, Session } from './protocol'
import { clearStoredSession, readStoredSession, writeStoredSession } from './token'
import { disconnectWallet, signInWithWallet } from './wallet'

interface SessionContext {
  /** False until we know whether there is a stored session. */
  ready: boolean
  session: Session | null
  store: LiveStore
  connectWallet: () => Promise<Session>
  observe: (address: string) => Promise<Session>
  signOut: () => Promise<void>
}

const Context = createContext<SessionContext | null>(null)
const store = new LiveStore(LIVE_URL)

export const liveStore = store

export function SessionProvider({ children }: PropsWithChildren) {
  const [ready, setReady] = useState(false)
  const [session, setSession] = useState<Session | null>(null)

  const adopt = useCallback(async (next: Session) => {
    await writeStoredSession(next)
    setSession(next)
    store.connect(next.token)
    return next
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const stored = await readStoredSession()
      if (stored) {
        // Show what we had at once; the server then confirms or corrects it.
        if (!cancelled) {
          setSession(stored)
          store.connect(stored.token)
        }
        try {
          const fresh = await api.session(stored.token)
          if (!cancelled) {
            setSession(fresh)
            await writeStoredSession(fresh)
          }
        } catch (error) {
          // Only forget the session when the server says it is gone. Offline is not signed out.
          if (error instanceof ApiError && error.expired) {
            await clearStoredSession()
            if (!cancelled) {
              store.disconnect()
              setSession(null)
            }
          }
        }
      }
      if (!cancelled) setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') store.wake()
    })
    return () => subscription.remove()
  }, [])

  const value = useMemo<SessionContext>(
    () => ({
      ready,
      session,
      store,
      connectWallet: async () => adopt(await signInWithWallet()),
      observe: async (address) => adopt(await api.observe(address.trim())),
      signOut: async () => {
        const token = session?.token
        store.disconnect()
        setSession(null)
        await clearStoredSession()
        if (token) await api.signOut(token).catch(() => undefined)
        await disconnectWallet()
      },
    }),
    [ready, session, adopt],
  )

  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useSession() {
  const value = useContext(Context)
  if (!value) throw new Error('useSession must be used inside SessionProvider')
  return value
}

export function useLive<T>(select: (state: LiveState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.getSnapshot()))
}

export const useBed = (bedId: string | undefined): Bed | undefined => useLive((s) => s.beds.find((b) => b.id === bedId))

/** An alarm by id, wherever it lives: on a bed, or floating free (a drill with no beds). */
export const useAlarm = (alarmId: string | undefined): Alarm | undefined =>
  useLive((s) => {
    for (const bed of s.beds) {
      const found = bed.alarms.find((a) => a.id === alarmId)
      if (found) return found
    }
    return s.floating.find((a) => a.id === alarmId)
  })

const QUIET_PHASES = new Set(['ended'])

/** Every alarm on screen across all beds, worst first. */
export function sortAlarms(beds: Bed[], floating: Alarm[] = []): Alarm[] {
  const rank = { HIGH: 0, MEDIUM: 1, TECHNICAL: 2, LOW: 3 } as const
  return [...beds.flatMap((b) => b.alarms), ...floating]
    .filter((a) => !QUIET_PHASES.has(a.phase))
    .sort((a, b) => rank[a.soundAs] - rank[b.soundAs] || b.raisedAt - a.raisedAt)
}

/** A clock that ticks, corrected for the difference between this phone and the server. */
export function useNow(intervalMs = 1000): number {
  const skew = useLive((s) => s.clockSkew)
  const [now, setNow] = useState(() => Date.now() + skew)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() + skew), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, skew])
  return now
}
