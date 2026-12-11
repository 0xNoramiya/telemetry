// Background handlers must be registered before the app renders: Android can
// start this file headless, with no UI, to deliver a push or a notification action.
import './lib/background'
import 'expo-router/entry'
