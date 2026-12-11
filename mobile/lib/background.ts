import notifee from 'react-native-notify-kit'
import { handleNotificationEvent, registerBackgroundPush } from './alarms'

// Runs with no UI: an action pressed on a notification while the app is closed.
notifee.onBackgroundEvent(handleNotificationEvent)

// A data push that arrives while the app is closed. It carries the alarm; we raise it.
registerBackgroundPush()

// The "Monitoring" notification (holdWatch) runs this for as long as it is up. It has no work of
// its own: staying unfinished is what keeps timers, and so reconnects, running with the screen off.
notifee.registerForegroundService(() => new Promise<void>(() => undefined))
