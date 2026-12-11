// Expo config plugin for the three native things an alarm needs that no other
// plugin sets up:
//
//  1. The alarm tones as Android raw resources, so notification channels can
//     name them as their sound.
//  2. An app started cold by an alarm comes up over the lock screen. While the
//     app is already running, modules/lock-screen switches that on and off
//     from JavaScript; this covers the start before any JavaScript has run.
//
//  3. The notification library's foreground service gets a type. Android 14
//     refuses to start one without it. "specialUse" is the honest one: none of
//     the named types covers holding a connection open for alarms, and the
//     timed ones (dataSync) are stopped after six hours.
//
// The manifest attributes showWhenLocked and turnScreenOn are deliberately not
// used. They are permanent, and with them the phone woke itself back up every
// time it was put to sleep with the app in front.
const fs = require('node:fs')
const path = require('node:path')
const { withAndroidManifest, withDangerousMod, withMainActivity } = require('expo/config-plugins')

const SOUNDS = ['alarm_high', 'alarm_medium', 'alarm_low', 'alarm_technical']

function withAlarmSounds(config) {
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const from = path.join(cfg.modRequest.projectRoot, 'assets', 'sounds')
      const to = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'raw')
      fs.mkdirSync(to, { recursive: true })
      for (const name of SOUNDS) {
        const source = path.join(from, `${name}.wav`)
        if (!fs.existsSync(source)) throw new Error(`Missing ${source}. Run: python3 scripts/make_tones.py`)
        fs.copyFileSync(source, path.join(to, `${name}.wav`))
      }
      return cfg
    },
  ])
}

const MARKER = '// with-alarm-native'
const ANCHOR = 'super.onCreate(null)'
const COLD_START = `
    ${MARKER}: started by an unanswered HIGH alarm, so come up over the lock screen.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      val notifications = getSystemService(android.app.NotificationManager::class.java)?.activeNotifications
      if (notifications?.any { it.notification.channelId?.startsWith("alarm-high") == true } == true) {
        setShowWhenLocked(true)
      }
    }`

function patchMainActivity(source) {
  if (source.includes(MARKER)) return source
  if (!source.includes(ANCHOR) || !source.includes('import android.os.Build')) {
    throw new Error('with-alarm-native: MainActivity.kt is not the shape this plugin expects')
  }
  return source.replace(ANCHOR, `${ANCHOR}${COLD_START}`)
}

function withLockScreenActivity(config) {
  return withMainActivity(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') throw new Error('with-alarm-native: MainActivity is expected to be Kotlin')
    cfg.modResults.contents = patchMainActivity(cfg.modResults.contents)
    return cfg
  })
}

const WATCH_SERVICE = 'app.notifee.core.ForegroundService'
const WATCH_PURPOSE =
  'Holds a live connection to the alarm server so that price and liquidity alarms for the tokens the user is monitoring can sound while the screen is off.'

function withWatchService(config) {
  return withAndroidManifest(config, (cfg) => {
    const application = cfg.modResults.manifest.application[0]
    application.service = (application.service ?? []).filter((s) => s.$['android:name'] !== WATCH_SERVICE)
    application.service.push({
      $: { 'android:name': WATCH_SERVICE, 'android:exported': 'false', 'android:foregroundServiceType': 'specialUse' },
      property: [
        { $: { 'android:name': 'android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE', 'android:value': WATCH_PURPOSE } },
      ],
    })
    return cfg
  })
}

module.exports = function withAlarmNative(config) {
  return withWatchService(withLockScreenActivity(withAlarmSounds(config)))
}
module.exports.patchMainActivity = patchMainActivity
