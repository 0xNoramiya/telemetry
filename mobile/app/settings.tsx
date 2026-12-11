import Constants from 'expo-constants'
import * as IntentLauncher from 'expo-intent-launcher'
import { Redirect, router } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native'
import { Screen } from '@/components/screen'
import { ActionRow, Attribution, Button, Notice, SectionLabel } from '@/components/ui'
import {
  openBatterySettings,
  openNotificationSettings,
  readReadiness,
  requestNotifications,
  type Readiness,
} from '@/lib/alarms'
import { api } from '@/lib/api'
import { API_URL } from '@/lib/config'
import { shortAddress } from '@/lib/format'
import type { Priority } from '@/lib/protocol'
import { useLive, useSession } from '@/lib/session'
import { color, font, onPriorityColor, priorityColor, priorityMark, radius, space, type } from '@/lib/theme'

const PACKAGE = Constants.expoConfig?.android?.package ?? 'fun.telemetry.monitor'

const openFullScreenSettings = () =>
  IntentLauncher.startActivityAsync('android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT', {
    data: `package:${PACKAGE}`,
  }).catch(() => openNotificationSettings())

/** Settings: is this phone actually able to wake you, and a drill to prove it. */
export default function Settings() {
  const { session, signOut } = useSession()
  const pushOnServer = useLive((s) => s.link === 'live')
  const bedCount = useLive((s) => s.beds.length)
  const [ready, setReady] = useState<Readiness | null>(null)
  const [serverPush, setServerPush] = useState<boolean | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const check = useCallback(() => {
    void readReadiness().then(setReady, () => setReady(null))
  }, [])

  // Every fix happens in Android's settings, outside the app. Check again on the way back.
  useEffect(() => {
    check()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check()
    })
    return () => subscription.remove()
  }, [check, bedCount])

  useEffect(() => {
    void api.health().then(
      (h) => setServerPush(h.push),
      () => setServerPush(null),
    )
  }, [pushOnServer])

  if (!session) return <Redirect href="/welcome" />

  const drill = async (priority: Priority) => {
    setMessage(null)
    try {
      await api.drill(session.token, priority)
      setMessage({
        ok: true,
        text: `${priority} drill raised. You should hear it and see it now. Lock the phone and run it again to test the lock screen.`,
      })
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : 'Could not start the drill.' })
    }
  }

  const allowNotifications = async () => {
    const granted = await requestNotifications()
    if (!granted) await openNotificationSettings()
    check()
  }

  const closedAppAlarms = ready?.pushBuiltIn && serverPush

  return (
    <Screen>
      <SectionLabel first>Can this phone wake you?</SectionLabel>
      <View>
        <Check
          title="Notifications"
          state={ready ? (ready.notifications ? 'ok' : 'fix') : 'unknown'}
          body={ready?.notifications ? 'Allowed.' : 'Off. Without them no alarm can sound or show.'}
          action={
            ready && !ready.notifications ? (
              <Button compact label="Allow notifications" onPress={allowNotifications} />
            ) : undefined
          }
        />
        <Check
          title="Full-screen alarms on the lock screen"
          state={ready ? (ready.fullScreen === false ? 'fix' : 'ok') : 'unknown'}
          body={
            ready?.fullScreen === false
              ? 'Not allowed. A HIGH alarm will show as a normal notification instead of taking over the screen.'
              : 'Allowed. A HIGH alarm lights the screen and opens over the lock screen.'
          }
          action={
            ready?.fullScreen === false ? (
              <Button compact label="Allow full-screen alarms" onPress={openFullScreenSettings} />
            ) : undefined
          }
        />
        <Check
          title="Battery optimisation"
          state={ready ? (ready.batteryUnrestricted ? 'ok' : 'fix') : 'unknown'}
          body={
            ready?.batteryUnrestricted
              ? 'Unrestricted.'
              : 'Android may delay or drop alarms for apps it is saving battery on. Set Telemetry to unrestricted.'
          }
          action={
            ready && !ready.batteryUnrestricted ? (
              <Button compact label="Open battery settings" onPress={() => openBatterySettings()} />
            ) : undefined
          }
        />
        <Check
          title="Alarms with the screen off"
          state={ready === null ? 'unknown' : ready.watching ? 'ok' : bedCount === 0 ? 'manual' : 'fix'}
          body={
            ready?.watching
              ? 'On. The “Monitoring” notification is holding the connection. Leave Telemetry running: swiping it out of recent apps ends it.'
              : bedCount === 0
                ? 'Starts when you admit a token. A “Monitoring” notification then holds the connection while the screen is off.'
                : 'Not holding the connection. Android stops it when it was started from the background. Close Telemetry and open it again.'
          }
        />
        <Check
          title="Do Not Disturb"
          state="manual"
          body="Android only lets an app through Do Not Disturb if you say so. Open the HIGH alarm channel and turn on “Override Do Not Disturb”."
          action={<Button compact label="Open HIGH alarm channel" onPress={() => openNotificationSettings('HIGH')} />}
        />
        <Check
          title="Alarms while the app is closed"
          state={ready === null || serverPush === null ? 'unknown' : closedAppAlarms ? 'ok' : 'fix'}
          body={
            closedAppAlarms
              ? 'On. The server pushes alarms to this phone even when Telemetry is not running.'
              : ready?.pushBuiltIn === false
                ? 'This build was made without push messaging, so alarms arrive only while Telemetry is running. Do not swipe it out of recent apps.'
                : 'The server has no push messaging configured, so alarms arrive only while Telemetry is running. Do not swipe it out of recent apps.'
          }
        />
      </View>

      <SectionLabel>Drill</SectionLabel>
      <View style={styles.block}>
        <Text style={type.bodyDim}>
          A drill raises a test alarm, marked DRILL everywhere it appears. Nothing happens to your tokens, and drills
          are left out of the burden report.
        </Text>
        {message ? (
          <Notice
            tone={message.ok ? 'info' : 'problem'}
            title={message.ok ? 'Drill running' : 'Drill did not start'}
            body={message.text}
          />
        ) : null}
        <View style={styles.drills}>
          {(['HIGH', 'MEDIUM', 'LOW'] as const).map((priority) => (
            <DrillButton key={priority} priority={priority} onPress={() => drill(priority)} />
          ))}
        </View>
      </View>

      <SectionLabel>Wallet</SectionLabel>
      <View style={styles.block}>
        <Text style={type.body}>
          {session.wallet
            ? `Connected ${shortAddress(session.wallet)}`
            : `Observing ${shortAddress(session.observing ?? '')} (read-only)`}
        </Text>
        <Text style={type.print}>
          {session.tier === 'seeker' ? 'Seeker tier' : 'Standard tier'}, {session.bedLimit} beds
        </Text>
      </View>
      <ActionRow
        label="Seeker tier and second device"
        note="What a Seeker unlocks, and pairing a phone that is called when you do not answer"
        onPress={() => router.push('/tier')}
      />
      <View style={styles.block}>
        <Button
          label={session.wallet ? 'Disconnect wallet' : 'Stop observing'}
          busyLabel="Signing out…"
          tone="ghost"
          onPress={async () => {
            await signOut()
            router.replace('/welcome')
          }}
        />
      </View>

      <SectionLabel>About</SectionLabel>
      <View style={styles.block}>
        <Text style={type.bodyDim}>
          Telemetry watches tokens and raises alarms. It is not financial advice, and an alarm is not a prediction. The
          limits are defaults you can tune, not validated thresholds. The alarm design borrows from medical alarm
          practice; Telemetry is not a medical device and claims no compliance with any standard.
        </Text>
        <Text style={type.bodyDim}>
          Swaps are routed by Jupiter and signed in your own wallet. Telemetry never holds keys or tokens.
        </Text>
        <Text style={type.caption}>
          Version {Constants.expoConfig?.version ?? '0.1.0'}, server {API_URL.replace(/^https?:\/\//, '')}
        </Text>
      </View>
      <Attribution />
    </Screen>
  )
}

type CheckState = 'ok' | 'fix' | 'manual' | 'unknown'
const STATE_WORD: Record<CheckState, string> = {
  ok: 'Ready',
  fix: 'Needs you',
  manual: 'Check by hand',
  unknown: 'Checking',
}

function Check({
  title,
  body,
  state,
  action,
}: {
  title: string
  body: string
  state: CheckState
  action?: React.ReactNode
}) {
  return (
    <View style={[styles.check, state === 'fix' && styles.checkFix]}>
      <View style={styles.checkHead}>
        <Text style={[type.heading, styles.flex]}>{title}</Text>
        <Text style={[type.print, styles.state, state === 'ok' && styles.stateOk, state === 'fix' && styles.stateFix]}>
          {STATE_WORD[state]}
        </Text>
      </View>
      <Text style={type.bodyDim}>{body}</Text>
      {action ? <View style={styles.checkAction}>{action}</View> : null}
    </View>
  )
}

const DRILL_WORD = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low' } as const

/** A drill button wears the colour and marks of the alarm it raises. */
function DrillButton({ priority, onPress }: { priority: 'HIGH' | 'MEDIUM' | 'LOW'; onPress: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const press = async () => {
    if (busy) return
    setBusy(true)
    try {
      await onPress()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Run a ${priority.toLowerCase()} priority drill`}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={press}
      android_ripple={{ color: color.press }}
      style={({ pressed }) => [
        styles.drill,
        { backgroundColor: priorityColor[priority] },
        (pressed || busy) && styles.pressed,
      ]}
    >
      <Text style={[type.stamp, styles.drillMark, { color: onPriorityColor[priority] }]}>{priorityMark[priority]}</Text>
      <Text style={[type.button, { color: onPriorityColor[priority] }]}>{DRILL_WORD[priority]}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  check: {
    paddingVertical: space.md,
    paddingHorizontal: space.lg,
    gap: space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  checkFix: { backgroundColor: color.mediumTint },
  checkHead: { flexDirection: 'row', alignItems: 'baseline', gap: space.md },
  checkAction: { alignItems: 'flex-start', paddingTop: space.sm },
  state: { color: color.inkFaint },
  stateOk: { color: color.scrub },
  stateFix: { color: color.ink, fontFamily: font.condensed },
  block: { paddingHorizontal: space.lg, gap: space.md },
  drills: { flexDirection: 'row', gap: space.sm },
  drill: {
    flex: 1,
    minHeight: 64,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    overflow: 'hidden',
  },
  drillMark: { fontSize: 18, lineHeight: 20, letterSpacing: 1.5 },
  pressed: { opacity: 0.7 },
})
