import { Redirect, router, useLocalSearchParams, useNavigation, usePreventRemove } from 'expo-router'
import { useRef, useState } from 'react'
import { Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native'
import { Screen } from '@/components/screen'
import { Button, Notice, PriorityMark } from '@/components/ui'
import { api } from '@/lib/api'
import {
  ALARM_KINDS,
  ALARM_META,
  DEFAULT_THRESHOLDS,
  type AlarmKind,
  type AlarmSetting,
  type Thresholds,
} from '@/lib/protocol'
import { useBed, useSession } from '@/lib/session'
import { color, HIT, radius, space, type } from '@/lib/theme'

const DELAY_STEP = 5
const DELAY_MAX = 300

const round = (n: number) => Math.round(n * 100) / 100
const levelText = (kind: AlarmKind, level: number) => {
  const { unit } = ALARM_META[kind]
  return unit === 'x' ? `${level}×` : unit === '%' ? `${level}%` : `${level} ${unit}`
}

/** Alarm limits for one bed. Tuning them is how a monitor stops crying wolf. */
export default function Limits() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { session } = useSession()
  const bed = useBed(id)
  const [draft, setDraft] = useState<Thresholds | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const navigation = useNavigation()
  const saved = useRef(false)

  const dirty = !!bed && draft !== null && JSON.stringify(draft) !== JSON.stringify(bed.thresholds)
  usePreventRemove(dirty, ({ data }) => {
    if (saved.current) {
      navigation.dispatch(data.action)
      return
    }
    Alert.alert('Discard your changes?', 'The limits you changed have not been saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ])
  })

  if (!session) return <Redirect href="/welcome" />
  if (!bed) {
    return (
      <Screen contentStyle={styles.pad}>
        <Notice
          tone="info"
          title="This bed is empty"
          body="The token was discharged."
          action={<Button label="Back to the monitor" onPress={() => router.replace('/')} />}
        />
      </Screen>
    )
  }

  const limits = draft ?? bed.thresholds
  const change = (kind: AlarmKind, patch: Partial<AlarmSetting>) =>
    setDraft({ ...limits, [kind]: { ...limits[kind], ...patch } })

  const save = async () => {
    if (!draft) return
    setProblem(null)
    try {
      await api.thresholds(session.token, bed.id, draft)
      saved.current = true
      router.back()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not save the limits.')
    }
  }

  return (
    <Screen
      footer={
        <>
          <Button
            label={dirty ? 'Save limits' : 'No changes'}
            busyLabel="Saving…"
            tone="primary"
            disabled={!dirty}
            onPress={save}
          />
          <Button
            label="Reset to defaults"
            tone="ghost"
            onPress={() => setDraft(structuredClone(DEFAULT_THRESHOLDS))}
          />
        </>
      }
    >
      <View style={styles.intro}>
        <Text style={type.title}>{bed.symbol}</Text>
        <Text style={type.bodyDim}>
          Each alarm fires when its limit is crossed and stays crossed for the delay. The defaults are a starting point,
          not advice. A longer delay filters out blips; a tighter limit catches more and cries wolf more.
        </Text>
      </View>
      {problem ? <Notice title="Not saved" body={problem} /> : null}

      {ALARM_KINDS.map((kind) => {
        const meta = ALARM_META[kind]
        const setting = limits[kind]
        return (
          <View key={kind} style={styles.alarm}>
            <View style={styles.head}>
              <PriorityMark priority={meta.priority} style={styles.mark} />
              <Text style={[type.heading, styles.flex]}>{meta.title}</Text>
              <Switch
                accessibilityLabel={`${meta.title} alarm`}
                value={setting.enabled}
                hitSlop={12}
                onValueChange={(enabled) => change(kind, { enabled })}
                trackColor={{ false: color.ruleStrong, true: color.scrub }}
                thumbColor={color.paper}
              />
            </View>
            {setting.enabled ? (
              <>
                <Stepper
                  label={meta.levelLabel}
                  value={levelText(kind, setting.level)}
                  onDown={() => change(kind, { level: round(Math.max(meta.min, setting.level - meta.step)) })}
                  onUp={() => change(kind, { level: round(Math.min(meta.max, setting.level + meta.step)) })}
                  atMin={setting.level <= meta.min}
                  atMax={setting.level >= meta.max}
                />
                <Stepper
                  label="Must hold for"
                  value={setting.delaySec === 0 ? 'No delay' : `${setting.delaySec}s`}
                  onDown={() => change(kind, { delaySec: Math.max(0, setting.delaySec - DELAY_STEP) })}
                  onUp={() => change(kind, { delaySec: Math.min(DELAY_MAX, setting.delaySec + DELAY_STEP) })}
                  atMin={setting.delaySec <= 0}
                  atMax={setting.delaySec >= DELAY_MAX}
                />
                <Text style={type.caption}>Reads {meta.feeds}.</Text>
              </>
            ) : (
              <Text style={meta.priority === 'HIGH' ? [type.body, styles.offHigh] : type.bodyDim}>
                {meta.priority === 'HIGH'
                  ? 'Off. This is one of the three alarms that warn of a rug. Nothing will wake you for it.'
                  : 'Off for this token.'}
              </Text>
            )}
          </View>
        )
      })}
    </Screen>
  )
}

function Stepper({
  label,
  value,
  onDown,
  onUp,
  atMin,
  atMax,
}: {
  label: string
  value: string
  onDown: () => void
  onUp: () => void
  atMin: boolean
  atMax: boolean
}) {
  return (
    <View
      style={styles.stepper}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment' && !atMax) onUp()
        if (event.nativeEvent.actionName === 'decrement' && !atMin) onDown()
      }}
    >
      <Text style={[type.label, styles.flex]}>{label}</Text>
      <StepButton sign="−" disabled={atMin} onPress={onDown} />
      <Text style={[type.number, styles.stepValue]}>{value}</Text>
      <StepButton sign="+" disabled={atMax} onPress={onUp} />
    </View>
  )
}

function StepButton({ sign, disabled, onPress }: { sign: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      importantForAccessibility="no"
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: color.press }}
      style={({ pressed }) => [styles.step, pressed && styles.pressed, disabled && styles.disabled]}
    >
      <Text style={styles.stepSign}>{sign}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pad: { paddingHorizontal: space.lg, paddingTop: space.md },
  intro: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.sm },
  alarm: {
    marginHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.lg,
    gap: space.sm,
    borderTopWidth: 2,
    borderTopColor: color.ink,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: HIT },
  mark: { alignSelf: 'center' },
  offHigh: { backgroundColor: color.mediumTint, padding: space.md },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  step: {
    width: HIT,
    height: HIT,
    borderRadius: radius.control,
    borderWidth: 1.5,
    borderColor: color.ink,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  stepSign: { ...type.number, fontSize: 26, lineHeight: 28 },
  stepValue: { minWidth: 76, textAlign: 'center' },
  pressed: { opacity: 0.6 },
  disabled: { opacity: 0.3 },
})
