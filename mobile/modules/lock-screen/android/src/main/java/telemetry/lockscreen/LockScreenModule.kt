package telemetry.lockscreen

import android.os.Build
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Lets JavaScript decide when the app may show over the lock screen.
 *
 * Declaring this on the activity in the manifest is permanent: the monitor
 * would then sit on top of the lock screen all the time, and with the
 * turn-screen-on flag beside it the phone could not be put to sleep while the
 * app was in front. So it is switched on for an unanswered HIGH alarm and off
 * again when the alarm is answered.
 */
class LockScreenModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TelemetryLockScreen")

    AsyncFunction("setShowWhenLocked") { show: Boolean ->
      val activity = appContext.currentActivity
      if (activity == null) {
        false
      } else {
        activity.runOnUiThread {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            activity.setShowWhenLocked(show)
          } else if (show) {
            @Suppress("DEPRECATION")
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
          } else {
            @Suppress("DEPRECATION")
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED)
          }
        }
        true
      }
    }
  }
}
