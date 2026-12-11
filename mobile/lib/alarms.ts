import { requireOptionalNativeModule } from 'expo'
import Constants from 'expo-constants'
import notifee, {
  AndroidCategory,
  AndroidForegroundServiceType,
  AndroidImportance,
  AndroidNotificationSetting,
  AndroidVisibility,
  AuthorizationStatus,
  EventType,
  type Event,
} from 'react-native-notify-kit'
import { api } from './api'
import type { Alarm, AlarmEventKind, Priority, PushPayload } from './protocol'
import { priorityColor } from './theme'
import { readStoredToken } from './token'

/**
 * Android fixes a channel's sound and importance when it is first created, so
 * a change to either needs a new id. Bump the suffix; never edit in place.
 */
export const CHANNEL: Record<Priority, string> = {
  HIGH: 'alarm-high-v1',
  MEDIUM: 'alarm-medium-v1',
  LOW: 'alarm-low-v1',
  TECHNICAL: 'alarm-technical-v1',
}
const CHANNEL_SILENCED = 'alarm-silenced-v1'
const CHANNEL_WATCH = 'watch-v1'
const WATCH_ID = 'watch'

/** Generated at prebuild from assets/images/notification-icon.png. */
const SMALL_ICON = 'ic_stat_alarm'

const ACTION_ACK = 'ack'
const ACTION_SILENCE = 'silence'

/** True when the build carries Firebase, so alarms can arrive with the app closed. */
export const PUSH_BUILT_IN = (Constants.expoConfig?.extra as { push?: boolean } | undefined)?.push === true

let channelsReady: Promise<void> | null = null

export function ensureChannels(): Promise<void> {
  channelsReady ??= (async () => {
    await notifee.createChannels([
      {
        id: CHANNEL.HIGH,
        name: 'High priority alarms',
        description: 'Liquidity arrest, insider dump, crash. Sounds until you respond.',
        importance: AndroidImportance.HIGH,
        sound: 'alarm_high',
        vibration: true,
        vibrationPattern: [200, 300, 200, 300, 200, 700],
        visibility: AndroidVisibility.PUBLIC,
        // Honoured only once the user allows it in the channel's settings. We ask; Android decides.
        bypassDnd: true,
        lights: true,
      },
      {
        id: CHANNEL.MEDIUM,
        name: 'Medium priority alarms',
        description: 'Haemorrhage, sell pressure, security change, concentration rising.',
        importance: AndroidImportance.HIGH,
        sound: 'alarm_medium',
        vibration: true,
        vibrationPattern: [200, 400, 200, 400],
        visibility: AndroidVisibility.PUBLIC,
      },
      {
        id: CHANNEL.LOW,
        name: 'Low priority alarms',
        description: 'Drift, and positions too large to exit cleanly.',
        importance: AndroidImportance.DEFAULT,
        sound: 'alarm_low',
        visibility: AndroidVisibility.PUBLIC,
      },
      {
        id: CHANNEL.TECHNICAL,
        name: 'Technical alarms',
        description: 'Leads off: the monitor has lost its data.',
        importance: AndroidImportance.DEFAULT,
        sound: 'alarm_technical',
        visibility: AndroidVisibility.PUBLIC,
      },
      {
        id: CHANNEL_SILENCED,
        name: 'Silenced alarms',
        description: 'An alarm you silenced for two minutes. Shown, not sounded.',
        importance: AndroidImportance.LOW,
        visibility: AndroidVisibility.PUBLIC,
      },
      {
        id: CHANNEL_WATCH,
        name: 'Monitoring',
        description: 'Stays up while Telemetry holds its connection, so alarms can sound with the screen off.',
        importance: AndroidImportance.LOW,
        visibility: AndroidVisibility.PUBLIC,
      },
    ])
  })()
  return channelsReady
}

/** Everything a notification needs. An Alarm has all of it; so does a push payload. */
export type AlarmSignal = Pick<
  PushPayload,
  'alarmId' | 'bedId' | 'mint' | 'symbol' | 'kind' | 'soundAs' | 'label' | 'title' | 'explanation' | 'raisedAt'
>

export const signalOf = (alarm: Alarm): AlarmSignal => ({
  alarmId: alarm.id,
  bedId: alarm.bedId,
  mint: alarm.mint,
  symbol: alarm.symbol,
  kind: alarm.kind,
  soundAs: alarm.soundAs,
  label: alarm.label,
  title: alarm.title,
  explanation: alarm.explanation,
  raisedAt: String(alarm.raisedAt),
})

/** Signals seen from a push, for a device that has no live socket (the paired second device). */
const remembered = new Map<string, AlarmSignal>()
export const recallSignal = (alarmId: string) => remembered.get(alarmId)

// The same event can arrive twice, once over the socket and once by push.
const seen = new Map<string, number>()
function firstSighting(alarmId: string, event: AlarmEventKind): boolean {
  const now = Date.now()
  for (const [key, at] of seen) if (now - at > 20_000) seen.delete(key)
  const key = `${alarmId}|${event}`
  if (seen.has(key)) return false
  seen.set(key, now)
  return true
}

/** DRILL and REPLAY are named in the first word of the notification, not in small print. */
function headline(signal: AlarmSignal, event: AlarmEventKind): string {
  const prefix = signal.label === 'LIVE' ? '' : `${signal.label} · `
  const tail = event === 'rapid_response' ? ' · unanswered for 60 s' : ''
  return `${prefix}${signal.symbol}: ${signal.title}${tail}`
}

/**
 * Turns one alarm event into what the phone does about it. Notifications are
 * the single source of sound, so an alarm sounds the same whether the app is
 * open, in the background, or closed.
 */
const lockScreen = requireOptionalNativeModule<{ setShowWhenLocked(show: boolean): Promise<boolean> }>(
  'TelemetryLockScreen',
)

/**
 * Whether the app's screen may show over the lock screen. On only while a HIGH
 * alarm is unanswered: left on, the monitor would sit over the lock screen for
 * anyone who picks the phone up.
 */
export async function showOverLockScreen(show: boolean): Promise<void> {
  try {
    await lockScreen?.setShowWhenLocked(show)
  } catch {
    // No activity yet. The alarm bridge sets it again once the app is on screen.
  }
}

export async function presentAlarm(signal: AlarmSignal, event: AlarmEventKind): Promise<void> {
  if (!firstSighting(signal.alarmId, event)) return
  remembered.set(signal.alarmId, signal)
  await ensureChannels()

  if (event === 'ended' || event === 'acknowledged') {
    await notifee.cancelNotification(signal.alarmId)
    remembered.delete(signal.alarmId)
    return
  }
  // The condition cleared, but a latching alarm stays up until someone looks at it.
  if (event === 'cleared') return

  const data = { ...signal, type: 'alarm', event }
  const pressAction = { id: 'default', launchActivity: 'default' }

  if (event === 'silenced') {
    // Cancel first: that is what stops a looping tone.
    await notifee.cancelNotification(signal.alarmId)
    await notifee.displayNotification({
      id: signal.alarmId,
      title: headline(signal, event),
      body: `Silenced for 2 minutes. ${signal.explanation}`,
      data,
      android: {
        channelId: CHANNEL_SILENCED,
        smallIcon: SMALL_ICON,
        color: priorityColor[signal.soundAs],
        pressAction,
        showTimestamp: true,
        timestamp: Number(signal.raisedAt),
        actions: [{ title: 'Acknowledge', pressAction: { id: ACTION_ACK } }],
      },
    })
    return
  }

  const high = signal.soundAs === 'HIGH'
  // Before the notification, so the full-screen intent finds the screen already allowed over the lock.
  if (high) await showOverLockScreen(true)
  await notifee.displayNotification({
    id: signal.alarmId,
    title: headline(signal, event),
    body: signal.explanation,
    data,
    android: {
      channelId: CHANNEL[signal.soundAs],
      smallIcon: SMALL_ICON,
      color: priorityColor[signal.soundAs],
      category: high ? AndroidCategory.ALARM : undefined,
      importance:
        signal.soundAs === 'HIGH' || signal.soundAs === 'MEDIUM' ? AndroidImportance.HIGH : AndroidImportance.DEFAULT,
      visibility: AndroidVisibility.PUBLIC,
      pressAction,
      // Wakes the screen and opens the alarm over the lock screen, where Android allows it.
      fullScreenAction: high ? pressAction : undefined,
      lightUpScreen: high,
      loopSound: high,
      ongoing: high,
      autoCancel: false,
      showTimestamp: true,
      timestamp: Number(signal.raisedAt),
      actions: [
        { title: 'Silence 2 min', pressAction: { id: ACTION_SILENCE } },
        { title: 'Acknowledge', pressAction: { id: ACTION_ACK } },
      ],
    },
  })
}

/**
 * Brings the notification shade in line with the alarms the server says are
 * live: called after every reconnect, because a phone that was offline may
 * have missed both an alarm and the news that one ended.
 */
export async function reconcileAlarms(live: { signal: AlarmSignal; sounding: boolean }[]): Promise<void> {
  await ensureChannels()
  const shown = await notifee.getDisplayedNotifications()
  const shownIds = new Set<string>()
  const wanted = new Set(live.map((l) => l.signal.alarmId))
  for (const item of shown) {
    const id = item.notification.id
    if (!id || (item.notification.data as { type?: string } | undefined)?.type !== 'alarm') continue
    shownIds.add(id)
    if (!wanted.has(id)) await notifee.cancelNotification(id)
  }
  for (const { signal, sounding } of live) {
    if (sounding && !shownIds.has(signal.alarmId)) await presentAlarm(signal, 'raised')
  }
}

/**
 * Stops this phone sounding an alarm without telling the server: for a paired
 * device, which has no session, and for a phone that cannot reach the server.
 * The alarm itself is untouched and will sound again on its next reminder.
 */
export async function quietAlarm(alarmId: string): Promise<void> {
  await notifee.cancelNotification(alarmId)
}

type Opener = (alarmId: string) => void
let opener: Opener | null = null
let pendingOpen: string | null = null

/** The UI registers how to show an alarm; until it has, the request waits. */
export function setAlarmOpener(next: Opener | null) {
  opener = next
  if (next && pendingOpen) {
    const id = pendingOpen
    pendingOpen = null
    next(id)
  }
}

function open(alarmId: string) {
  if (opener) opener(alarmId)
  else pendingOpen = alarmId
}

/** One handler for notification presses, in the foreground and with the app closed. */
export async function handleNotificationEvent({ type, detail }: Event): Promise<void> {
  const data = detail.notification?.data as Partial<AlarmSignal> | undefined
  const alarmId = data?.alarmId
  if (typeof alarmId !== 'string') return
  if (data && typeof data.title === 'string' && !remembered.has(alarmId)) remembered.set(alarmId, data as AlarmSignal)

  if (type === EventType.PRESS) {
    open(alarmId)
    return
  }
  if (type !== EventType.ACTION_PRESS) return

  const action = detail.pressAction?.id
  if (action !== ACTION_ACK && action !== ACTION_SILENCE) return
  const token = await readStoredToken()
  if (action === ACTION_ACK) {
    await notifee.cancelNotification(alarmId)
    if (token) await api.acknowledge(token, alarmId).catch(() => undefined)
    return
  }
  if (token) {
    // The server answers with a `silenced` event, which swaps in the quiet notification.
    const sent = await api.silence(token, alarmId).then(
      () => true,
      () => false,
    )
    if (sent) return
  }
  // No session (a paired device) or no network: at least stop the noise here.
  await notifee.cancelNotification(alarmId)
}

/** An alarm the app was launched from: a tap, or a full-screen intent on the lock screen. */
export async function openLaunchAlarm(): Promise<void> {
  const initial = await notifee.getInitialNotification()
  const data = initial?.notification.data as Partial<AlarmSignal> | undefined
  if (typeof data?.alarmId !== 'string') return
  if (typeof data.title === 'string') remembered.set(data.alarmId, data as AlarmSignal)
  open(data.alarmId)
}

export const subscribeForeground = () => notifee.onForegroundEvent((event) => void handleNotificationEvent(event))

// ───────────────────────────── the watch

let watching: number | null = null

/**
 * Android cuts an app's connections seconds after the screen goes dark, unless
 * the app is visibly doing something. This puts up the "Monitoring"
 * notification that says so, which keeps the live connection, and so the
 * alarms, through the night. Android only allows it to start while the app is
 * in front; a refusal is retried the next time it is.
 */
export async function holdWatch(beds: number): Promise<void> {
  if (watching === beds) return
  await ensureChannels()
  try {
    await notifee.displayNotification({
      id: WATCH_ID,
      title: beds === 1 ? 'Monitoring 1 token' : `Monitoring ${beds} tokens`,
      body: 'Alarms can sound with the screen off while this is showing.',
      android: {
        channelId: CHANNEL_WATCH,
        asForegroundService: true,
        foregroundServiceTypes: [AndroidForegroundServiceType.FOREGROUND_SERVICE_TYPE_SPECIAL_USE],
        smallIcon: SMALL_ICON,
        ongoing: true,
        onlyAlertOnce: true,
        showTimestamp: false,
        pressAction: { id: 'default', launchActivity: 'default' },
      },
    })
    watching = beds
  } catch {
    watching = null
  }
}

export async function releaseWatch(): Promise<void> {
  if (watching === null) return
  watching = null
  await notifee.stopForegroundService().catch(() => undefined)
}

// ───────────────────────────── readiness

export interface Readiness {
  notifications: boolean
  /** Null on Android versions with no such setting: it is always allowed there. */
  fullScreen: boolean | null
  batteryUnrestricted: boolean
  pushBuiltIn: boolean
  /** The "Monitoring" notification is up and holding the connection. */
  watching: boolean
}

export async function readReadiness(): Promise<Readiness> {
  const [settings, optimised] = await Promise.all([
    notifee.getNotificationSettings(),
    notifee.isBatteryOptimizationEnabled(),
  ])
  const fullScreen = settings.android.fullScreenIntent
  return {
    notifications: settings.authorizationStatus === AuthorizationStatus.AUTHORIZED,
    fullScreen:
      fullScreen === undefined || fullScreen === AndroidNotificationSetting.NOT_SUPPORTED
        ? null
        : fullScreen === AndroidNotificationSetting.ENABLED,
    batteryUnrestricted: !optimised,
    pushBuiltIn: PUSH_BUILT_IN,
    watching: watching !== null,
  }
}

export async function requestNotifications(): Promise<boolean> {
  await ensureChannels()
  const settings = await notifee.requestPermission()
  return settings.authorizationStatus === AuthorizationStatus.AUTHORIZED
}

export const openNotificationSettings = (priority?: Priority) =>
  notifee.openNotificationSettings(priority ? CHANNEL[priority] : undefined)
export const openBatterySettings = () => notifee.openBatteryOptimizationSettings()

// ───────────────────────────── push (only in builds that carry Firebase)

interface RemoteMessage {
  data?: Record<string, string | object>
}

function messagingModule(): typeof import('@react-native-firebase/messaging') | null {
  if (!PUSH_BUILT_IN) return null
  try {
    return require('@react-native-firebase/messaging') as typeof import('@react-native-firebase/messaging')
  } catch {
    return null
  }
}

export async function handleRemoteMessage(message: RemoteMessage): Promise<void> {
  const data = message.data as Partial<PushPayload> | undefined
  if (data?.type !== 'alarm' || typeof data.alarmId !== 'string' || typeof data.event !== 'string') return
  await presentAlarm(data as PushPayload, data.event)
}

/** This device's push address, or null when the build has no Firebase or the user said no. */
export async function pushToken(): Promise<string | null> {
  const mod = messagingModule()
  if (!mod) return null
  try {
    return await mod.getToken(mod.getMessaging())
  } catch {
    return null
  }
}

export function subscribePush(onToken: (token: string) => void): () => void {
  const mod = messagingModule()
  if (!mod) return () => undefined
  try {
    const messaging = mod.getMessaging()
    const offMessage = mod.onMessage(messaging, (message) => void handleRemoteMessage(message))
    const offToken = mod.onTokenRefresh(messaging, onToken)
    return () => {
      offMessage()
      offToken()
    }
  } catch {
    return () => undefined
  }
}

export function registerBackgroundPush() {
  const mod = messagingModule()
  if (!mod) return
  try {
    mod.setBackgroundMessageHandler(mod.getMessaging(), handleRemoteMessage)
  } catch {
    // No default Firebase app in this build. Alarms arrive over the live socket instead.
  }
}
