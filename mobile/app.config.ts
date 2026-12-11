import type { ConfigContext, ExpoConfig } from 'expo/config'

/**
 * The APK is built with one address baked in: our server. Every key
 * (CoinGecko, Jupiter, RPC, Firebase admin) lives there, never here.
 */
const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? 'http://10.0.2.2:8787'

// The fallback above is the Android emulator's route to a server on this
// machine. A store build that shipped with it would reach nothing, so an EAS
// build for anything but development refuses to start without a real https address.
const profile = process.env.EAS_BUILD_PROFILE
if (profile && profile !== 'development' && !apiUrl.startsWith('https://')) {
  throw new Error(
    `EXPO_PUBLIC_API_URL must be the https address of the Telemetry server for the "${profile}" build. Got: ${apiUrl}`,
  )
}

/**
 * google-services.json holds Firebase client identifiers. It is not a secret
 * in the usual sense, but it stays out of git all the same: it is supplied at
 * build time (an EAS file secret, or a local file). Without it the app still
 * builds, and alarms arrive over the live socket while the app is open.
 */
const googleServicesFile = process.env.GOOGLE_SERVICES_JSON ?? './google-services.json'
// `require` rather than an import: this file is evaluated by Expo's config loader in Node, not bundled into the app.
const hasFirebase = (require('fs') as { existsSync(path: string): boolean }).existsSync(googleServicesFile)

// The same two colours as lib/theme.ts: the chart sheet and the strip paper.
const SHEET = '#E7EBE8'
const PAPER = '#FFFCF8'

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Telemetry',
  slug: 'telemetry',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'telemetry',
  // The app is a sheet of chart paper. One theme, so there is no second one to fall out of sync.
  userInterfaceStyle: 'light',
  backgroundColor: SHEET,
  android: {
    package: 'fun.telemetry.monitor',
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: PAPER,
      backgroundImage: './assets/images/android-icon-background.png',
      foregroundImage: './assets/images/android-icon-foreground.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    ...(hasFirebase ? { googleServicesFile } : {}),
    permissions: [
      'android.permission.POST_NOTIFICATIONS',
      // Shows the HIGH alarm over the lock screen. Android 14+ asks the user to allow it.
      'android.permission.USE_FULL_SCREEN_INTENT',
      'android.permission.VIBRATE',
      'android.permission.WAKE_LOCK',
      'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
      // The "Monitoring" notification that keeps the live connection with the screen off.
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    ],
    blockedPermissions: ['android.permission.SYSTEM_ALERT_WINDOW', 'android.permission.RECORD_AUDIO'],
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    ['expo-dev-client', { showMenuAtLaunch: false, skipOnboarding: true }],
    [
      'expo-font',
      {
        fonts: [
          'node_modules/@expo-google-fonts/barlow-condensed/500Medium/BarlowCondensed_500Medium.ttf',
          'node_modules/@expo-google-fonts/barlow-condensed/600SemiBold/BarlowCondensed_600SemiBold.ttf',
          'node_modules/@expo-google-fonts/barlow/400Regular/Barlow_400Regular.ttf',
          'node_modules/@expo-google-fonts/barlow/500Medium/Barlow_500Medium.ttf',
          'node_modules/@expo-google-fonts/barlow/600SemiBold/Barlow_600SemiBold.ttf',
        ],
      },
    ],
    'expo-router',
    'expo-secure-store',
    [
      'expo-splash-screen',
      { image: './assets/images/splash-icon.png', imageWidth: 160, resizeMode: 'contain', backgroundColor: SHEET },
    ],
    [
      'expo-build-properties',
      {
        android: {
          usesCleartextTraffic: apiUrl.startsWith('http://'),
          // R8 renames and strips classes that Mobile Wallet Adapter and the notification
          // library reach by name, and that only shows as a wallet or alarm failure in a
          // release build on a device. Until a minified build has been through that test
          // on a phone, the release ships unminified: a few megabytes for a known-good APK.
          enableMinifyInReleaseBuilds: false,
          enableShrinkResourcesInReleaseBuilds: false,
        },
      },
    ],
    [
      'react-native-notify-kit',
      { android: { icons: [{ name: 'ic_stat_alarm', path: './assets/images/notification-icon.png', type: 'small' }] } },
    ],
    './plugins/with-alarm-native',
    './plugins/with-release-signing',
    ...(hasFirebase ? ['@react-native-firebase/app', '@react-native-firebase/messaging'] : []),
  ],
  experiments: { reactCompiler: true, typedRoutes: true },
  extra: { apiUrl, identityUri: process.env.EXPO_PUBLIC_IDENTITY_URI, push: hasFirebase },
})
