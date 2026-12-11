import { router, usePathname } from 'expo-router'
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { isSounding } from '@/components/alarm-row'
import {
  ensureChannels,
  holdWatch,
  openLaunchAlarm,
  presentAlarm,
  pushToken,
  reconcileAlarms,
  releaseWatch,
  setAlarmOpener,
  showOverLockScreen,
  signalOf,
  subscribeForeground,
  subscribePush,
} from '@/lib/alarms'
import { api } from '@/lib/api'
import { liveStore, useLive, useSession } from '@/lib/session'

let currentPath = '/'
/** HIGH alarms this run has already thrown full-screen. Backing out of one is the user's call; we do not drag them back. */
const autoOpened = new Set<string>()

function show(alarmId: string) {
  if (decodeURIComponent(currentPath) === `/alarm/${alarmId}`) return
  router.push({ pathname: '/alarm/[id]', params: { id: alarmId } })
}

/**
 * Connects the live data to the phone itself: sound and notification for
 * every alarm event, the full-screen alarm for HIGH, and this device's push
 * address registered with the server.
 */
export function AlarmBridge() {
  const { session } = useSession()
  const pathname = usePathname()
  const beds = useLive((s) => s.beds)
  const floating = useLive((s) => s.floating)
  const loaded = useLive((s) => s.loaded)
  const skew = useLive((s) => s.clockSkew)
  const token = session?.token

  useEffect(() => {
    currentPath = pathname
  }, [pathname])

  useEffect(() => {
    void ensureChannels()
    const offForeground = subscribeForeground()
    setAlarmOpener(show)
    void openLaunchAlarm()
    return () => {
      offForeground()
      setAlarmOpener(null)
    }
  }, [])

  useEffect(
    () =>
      liveStore.onAlarm((alarm, event) => {
        void presentAlarm(signalOf(alarm), event)
        const urgent = (event === 'raised' || event === 'escalated') && alarm.soundAs === 'HIGH'
        if (urgent && AppState.currentState === 'active' && !autoOpened.has(alarm.id)) {
          autoOpened.add(alarm.id)
          show(alarm.id)
        }
      }),
    [],
  )

  // After a reconnect, or on return to the app: catch up on what was missed.
  useEffect(() => {
    if (!loaded) return
    const now = Date.now() + skew
    const live = [...beds.flatMap((b) => b.alarms), ...floating].filter(
      (a) => a.phase === 'active' || a.phase === 'latched',
    )
    void reconcileAlarms(live.map((a) => ({ signal: signalOf(a), sounding: isSounding(a, now) })))
    // Over the lock screen only while a HIGH alarm is still asking for an answer.
    void showOverLockScreen(live.some((a) => a.soundAs === 'HIGH' && isSounding(a, now)))
    const urgent = live.find((a) => a.soundAs === 'HIGH' && isSounding(a, now) && !autoOpened.has(a.id))
    if (urgent && AppState.currentState === 'active') {
      autoOpened.add(urgent.id)
      show(urgent.id)
    }
  }, [loaded, beds, floating, skew])

  // Hold the connection through screen-off for as long as there is something to watch.
  const watched = token ? beds.length : 0
  useEffect(() => {
    if (watched === 0) {
      void releaseWatch()
      return
    }
    const hold = () => {
      if (AppState.currentState === 'active') void holdWatch(watched)
    }
    hold()
    const subscription = AppState.addEventListener('change', hold)
    return () => subscription.remove()
  }, [watched])

  useEffect(() => {
    if (!token) return
    const register = (address: string) => void api.pushToken(token, address).catch(() => undefined)
    void pushToken().then((address) => {
      if (address) register(address)
    })
    return subscribePush(register)
  }, [token])

  return null
}
