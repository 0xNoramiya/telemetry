import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { DataTag, PriorityMark } from '@/components/ui'
import { ago } from '@/lib/format'
import type { Alarm } from '@/lib/protocol'
import { color, font, HIT, priorityTint, space, type } from '@/lib/theme'

/** What state an alarm is in, in words. Colour alone never carries it. */
export function phaseWord(alarm: Alarm, now: number): string {
  if (alarm.phase === 'ended') return 'Ended'
  if (alarm.phase === 'acknowledged') return 'Acknowledged'
  if (alarm.phase === 'latched') return 'Cleared, awaiting acknowledgement'
  if (alarm.silencedUntil && alarm.silencedUntil > now)
    return `Silenced ${Math.max(1, Math.ceil((alarm.silencedUntil - now) / 1000))}s`
  return 'Sounding'
}

export const isSounding = (alarm: Alarm, now: number) =>
  alarm.phase === 'active' && !(alarm.silencedUntil && alarm.silencedUntil > now)

export const openAlarm = (alarmId: string) => router.push({ pathname: '/alarm/[id]', params: { id: alarmId } })

/**
 * One line of the alarm list. While the alarm sounds the whole line is
 * highlighted in its priority; once it has been answered only the mark keeps
 * the colour.
 */
export function AlarmRow({
  alarm,
  now,
  showSymbol = true,
  brief = false,
}: {
  alarm: Alarm
  now: number
  showSymbol?: boolean
  /** Leaves the explanation to the alarm screen, where several alarms share a screen with the strips. */
  brief?: boolean
}) {
  const state = phaseWord(alarm, now)
  const sounding = isSounding(alarm, now)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${alarm.label === 'LIVE' ? '' : `${alarm.label}. `}${alarm.soundAs} priority alarm. ${alarm.symbol}: ${alarm.title}. ${alarm.explanation} ${state}.`}
      accessibilityHint="Opens the alarm"
      onPress={() => openAlarm(alarm.id)}
      android_ripple={{ color: color.press }}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: sounding ? priorityTint[alarm.soundAs] : color.paper },
        pressed && styles.pressed,
      ]}
    >
      <PriorityMark priority={alarm.soundAs} sounding={sounding} />
      <View style={styles.body}>
        <View style={styles.titleLine}>
          <Text style={[type.heading, styles.title]} numberOfLines={1}>
            {showSymbol ? <Text style={styles.symbol}>{alarm.symbol} </Text> : null}
            {alarm.title}
          </Text>
          <DataTag label={alarm.label} />
        </View>
        {brief ? null : (
          <Text style={type.bodyDim} numberOfLines={2}>
            {alarm.explanation}
          </Text>
        )}
        <Text style={type.print}>
          {state}, raised {ago(alarm.raisedAt, now)}
        </Text>
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: {
    minHeight: HIT,
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
  },
  pressed: { opacity: 0.8 },
  body: { flex: 1, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title: { flexShrink: 1 },
  symbol: { fontFamily: font.condensed, fontSize: 20 },
})
