import * as Haptics from 'expo-haptics'
import { router, useLocalSearchParams } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { isSounding, phaseWord } from '@/components/alarm-row'
import { Attribution, Button, DataTag, Figure, Notice, PriorityMark } from '@/components/ui'
import { quietAlarm, recallSignal } from '@/lib/alarms'
import { api } from '@/lib/api'
import { ago, clock, dateTime } from '@/lib/format'
import { SILENCE_MS, type Alarm } from '@/lib/protocol'
import { liveStore, useAlarm, useBed, useNow, useSession } from '@/lib/session'
import { color, onPriorityColor, priorityColor, space, type } from '@/lib/theme'

const PRIORITY_LINE = {
  HIGH: 'High priority',
  MEDIUM: 'Medium priority',
  LOW: 'Low priority',
  TECHNICAL: 'Technical alarm',
} as const

const LABEL_LINE = {
  DRILL: 'DRILL. This is a test. Nothing happened to your tokens.',
  REPLAY: 'REPLAY of a recorded event. This is not happening now.',
} as const

/** The server did not hear the tap, so the alarm is still open there. Never leave the phone screaming with no way to stop it. */
const UNSENT =
  'The sound is stopped on this phone, but the alarm is still open on the server and will sound again. Try once more when you are back online.'
const reason = (error: unknown) => (error instanceof Error ? error.message : 'Could not reach the server.')

/** A tap on an alarm is often made half awake. The phone answers it in the hand as well as on the screen. */
const thump = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined)

function leave() {
  if (router.canGoBack()) router.back()
  else router.replace('/')
}

/**
 * The alarm screen. It answers three questions in order: how urgent, what
 * happened, and what can I do. The actions sit under the thumb.
 */
export default function AlarmScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { session } = useSession()
  const insets = useSafeAreaInsets()
  const live = useAlarm(id)
  const now = useNow()
  const [problem, setProblem] = useState<string | null>(null)

  // A paired second device has no session and no live feed: it knows only what the push told it.
  const signal = id ? recallSignal(id) : undefined
  const alarm: Alarm | undefined =
    live ??
    (signal
      ? {
          id: signal.alarmId,
          bedId: signal.bedId,
          mint: signal.mint,
          symbol: signal.symbol,
          kind: signal.kind,
          priority: signal.soundAs,
          soundAs: signal.soundAs,
          label: signal.label,
          phase: 'active',
          title: signal.title,
          explanation: signal.explanation,
          evidence: [],
          raisedAt: Number(signal.raisedAt),
          conditionClearedAt: null,
          acknowledgedAt: null,
          silencedUntil: null,
          escalatedAt: null,
          endedAt: null,
          exitedAt: null,
          recordedAt: null,
        }
      : undefined)
  const bed = useBed(alarm?.bedId)

  if (!alarm) {
    return (
      <View style={[styles.root, styles.centre, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <Notice
          tone="info"
          title="This alarm has ended"
          body="It was acknowledged, or the condition cleared."
          action={<Button label="Back to the monitor" onPress={leave} />}
        />
      </View>
    )
  }

  const tint = priorityColor[alarm.soundAs]
  const sounding = isSounding(alarm, now)
  const over = alarm.phase === 'ended' || alarm.phase === 'acknowledged'
  const canExit = Boolean(session?.wallet) && alarm.label === 'LIVE' && bed?.position != null && bed.position.amount > 0

  const acknowledge = async () => {
    thump()
    setProblem(null)
    if (!session) {
      // A paired device cannot acknowledge for the first phone. Closing stops the sound here.
      await quietAlarm(alarm.id)
      leave()
      return
    }
    try {
      await api.acknowledge(session.token, alarm.id)
      liveStore.patchAlarm(alarm.id, { phase: 'acknowledged', acknowledgedAt: now })
      leave()
    } catch (error) {
      await quietAlarm(alarm.id)
      setProblem(`${reason(error)} ${UNSENT}`)
    }
  }

  const silence = async () => {
    thump()
    setProblem(null)
    if (!session) return
    try {
      await api.silence(session.token, alarm.id)
      liveStore.patchAlarm(alarm.id, { silencedUntil: now + SILENCE_MS })
    } catch (error) {
      await quietAlarm(alarm.id)
      setProblem(`${reason(error)} ${UNSENT}`)
    }
  }

  const onTint = onPriorityColor[alarm.soundAs]

  return (
    <View style={styles.root}>
      {/* The top of the screen is the alarm's colour, and the bars over it follow. */}
      <StatusBar style={alarm.soundAs === 'HIGH' || alarm.soundAs === 'TECHNICAL' ? 'light' : 'dark'} />
      <View style={[styles.field, { backgroundColor: tint, paddingTop: insets.top + space.lg }]}>
        <View style={styles.priorityLine}>
          <PriorityMark priority={alarm.soundAs} sounding={sounding} inverted />
          <Text style={[styles.priorityText, { color: onTint }]} accessibilityRole="header">
            {PRIORITY_LINE[alarm.soundAs]}
          </Text>
        </View>
        <View accessible accessibilityLiveRegion="assertive" style={styles.what}>
          {/* The label sits beside the name as well as in the bar below: Android's own alarm banner covers part of the screen while it is up. */}
          <View style={styles.symbolRow}>
            <Text style={[type.title, { color: onTint }]}>{alarm.symbol}</Text>
            <DataTag label={alarm.label} tint={onTint} />
          </View>
          <Text style={[type.display, { color: onTint }]}>{alarm.title}</Text>
        </View>
      </View>

      {alarm.label !== 'LIVE' ? (
        <View style={styles.labelBar} accessibilityRole="alert">
          <Text style={type.heading}>{LABEL_LINE[alarm.label]}</Text>
          {alarm.label === 'REPLAY' && alarm.recordedAt ? (
            <Text style={type.heading}>It happened on {dateTime(alarm.recordedAt)}.</Text>
          ) : null}
        </View>
      ) : null}

      <ScrollView style={styles.flex} contentContainerStyle={styles.content}>
        <Text style={styles.explanation}>{alarm.explanation}</Text>

        <View style={styles.state}>
          <Text style={type.heading}>{phaseWord(alarm, now)}</Text>
          <Text style={type.print}>
            Raised {clock(alarm.raisedAt)}, {ago(alarm.raisedAt, now)}
            {alarm.escalatedAt ? `. Escalated from ${alarm.priority} at ${clock(alarm.escalatedAt)}` : ''}
          </Text>
          {alarm.phase === 'latched' ? (
            <Text style={type.bodyDim}>The condition has cleared. The alarm stays up until someone has seen it.</Text>
          ) : null}
        </View>

        {problem ? <Notice title="That did not work" body={problem} /> : null}

        {alarm.evidence.length > 0 ? (
          <View>
            <Text style={[type.heading, styles.evidenceHead]} accessibilityRole="header">
              Evidence
            </Text>
            {alarm.evidence.map((item) => (
              <View key={`${item.label}${item.source}`} style={styles.evidenceRow} accessible>
                <View style={styles.evidenceLine}>
                  <Text style={[type.label, styles.flex]}>{item.label}</Text>
                  <Figure style={type.number}>{item.value}</Figure>
                </View>
                <Text style={type.caption}>
                  {item.source}
                  {item.at ? `, ${clock(item.at)}` : ''}
                </Text>
              </View>
            ))}
            {alarm.label !== 'DRILL' ? <Attribution style={styles.attribution} /> : null}
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.actions, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
        {canExit ? (
          <Button
            label={`Exit ${alarm.symbol} to USDC`}
            tone="danger"
            onPress={() => router.push({ pathname: '/exit/[mint]', params: { mint: alarm.mint } })}
            accessibilityHint="Review a swap to USDC before signing. Nothing is sent yet."
          />
        ) : null}
        {over ? (
          <Button label="Close" tone="primary" onPress={leave} />
        ) : (
          <View style={styles.pair}>
            {session && alarm.phase === 'active' ? (
              <Button
                label={sounding ? 'Silence 2 min' : 'Silenced'}
                busyLabel="Silencing…"
                disabled={!sounding}
                grow
                onPress={silence}
                accessibilityHint="Stops the sound for two minutes. The alarm stays active."
              />
            ) : null}
            <Button
              label={session ? 'Acknowledge' : 'Close'}
              busyLabel={session ? 'Acknowledging…' : undefined}
              tone="primary"
              grow
              onPress={acknowledge}
              accessibilityHint={
                session
                  ? 'Confirms you have seen this alarm and stops it sounding'
                  : 'Stops the sound on this phone. Only the first phone can acknowledge the alarm.'
              }
            />
          </View>
        )}
        {bed ? (
          <Button
            label={`Open ${alarm.symbol} bedside`}
            tone="ghost"
            onPress={() => router.replace({ pathname: '/bed/[id]', params: { id: bed.id } })}
          />
        ) : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.sheet },
  flex: { flex: 1 },
  centre: { justifyContent: 'center', padding: space.xl },
  field: { paddingHorizontal: space.lg, paddingBottom: space.xl, gap: space.xl },
  priorityLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  priorityText: { ...type.title, fontSize: 22, lineHeight: 24 },
  what: { gap: space.xs },
  symbolRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  labelBar: {
    backgroundColor: color.paper,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    gap: 2,
    borderBottomWidth: 2,
    borderBottomColor: color.ink,
  },
  content: { padding: space.lg, gap: space.xl },
  explanation: { ...type.body, fontSize: 20, lineHeight: 28 },
  state: { gap: 2 },
  evidenceHead: { paddingTop: space.sm, paddingBottom: space.sm, borderTopWidth: 2, borderTopColor: color.ink },
  evidenceRow: {
    paddingVertical: space.sm,
    gap: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  evidenceLine: { flexDirection: 'row', alignItems: 'baseline', gap: space.md },
  attribution: { paddingHorizontal: 0 },
  actions: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.ruleStrong,
    backgroundColor: color.sheet,
  },
  pair: { flexDirection: 'row', gap: space.sm },
})
