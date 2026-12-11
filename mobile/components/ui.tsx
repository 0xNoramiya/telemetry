import { useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native'
import { Flash } from '@/components/flash'
import { ATTRIBUTION, type DataLabel, type Priority } from '@/lib/protocol'
import { color, HIT, onPriorityColor, priorityColor, priorityMark, radius, space, type } from '@/lib/theme'

type Tone = 'primary' | 'quiet' | 'danger' | 'ghost'

interface ButtonProps {
  label: string
  onPress: () => unknown
  tone?: Tone
  /** Shown instead of the label while `onPress` is running. */
  busyLabel?: string
  disabled?: boolean
  /** Fill the row. */
  grow?: boolean
  /** A button at the end of a list row: shorter, sized to its label. */
  compact?: boolean
  /** Only when the visible label is too terse to stand alone, like HIGH. */
  accessibilityLabel?: string
  accessibilityHint?: string
  style?: StyleProp<ViewStyle>
}

const tones: Record<Tone, { bg: string; fg: string; border: string }> = {
  primary: { bg: color.scrub, fg: color.onScrub, border: color.scrub },
  quiet: { bg: 'transparent', fg: color.ink, border: color.ink },
  danger: { bg: color.high, fg: color.onHigh, border: color.high },
  ghost: { bg: 'transparent', fg: color.inkDim, border: 'transparent' },
}

/** Runs `onPress` once, and reports busy until the promise it returned settles. */
function useAction(onPress: () => unknown, blocked: boolean | undefined) {
  const [busy, setBusy] = useState(false)
  const press = async () => {
    if (blocked || busy) return
    const result = onPress()
    if (!(result instanceof Promise)) return
    setBusy(true)
    try {
      await result
    } finally {
      setBusy(false)
    }
  }
  return { busy, press }
}

/**
 * Every button is at least 48 high, answers the press at once, and cannot be
 * fired twice while its action is still running.
 */
export function Button({
  label,
  onPress,
  tone = 'quiet',
  busyLabel,
  disabled,
  grow,
  compact,
  accessibilityLabel,
  accessibilityHint,
  style,
}: ButtonProps) {
  const { busy, press } = useAction(onPress, disabled)
  const t = tones[tone]
  const blocked = disabled || busy

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (busy && busyLabel ? busyLabel : label)}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: blocked, busy }}
      disabled={blocked}
      onPress={press}
      android_ripple={{ color: tone === 'primary' || tone === 'danger' ? 'rgba(255,255,255,0.18)' : color.press }}
      style={({ pressed }) => [
        styles.button,
        compact && styles.compact,
        { backgroundColor: t.bg, borderColor: t.border },
        grow && styles.grow,
        pressed && styles.pressed,
        disabled && styles.disabled,
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={t.fg} /> : null}
      <Text
        style={[type.button, styles.buttonText, tone === 'ghost' && styles.ghostText, { color: t.fg }]}
        numberOfLines={2}
      >
        {busy && busyLabel ? busyLabel : label}
      </Text>
    </Pressable>
  )
}

/**
 * A line in a list that does something when pressed: quieter than a button,
 * for the secondary things a screen offers.
 */
export function ActionRow({
  label,
  note,
  onPress,
  busyLabel,
  accessibilityHint,
  open,
}: {
  label: string
  note?: string
  onPress: () => unknown
  busyLabel?: string
  accessibilityHint?: string
  /** For a row that unfolds what is under it. */
  open?: boolean
}) {
  const { busy, press } = useAction(onPress, false)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={busy && busyLabel ? busyLabel : label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ busy, expanded: open }}
      disabled={busy}
      onPress={press}
      android_ripple={{ color: color.press }}
      style={({ pressed }) => [styles.actionRow, pressed && styles.rowPressed]}
    >
      <View style={styles.actionLine}>
        <View style={styles.actionText}>
          <Text style={styles.actionLabel}>{busy && busyLabel ? busyLabel : label}</Text>
          {note ? <Text style={type.caption}>{note}</Text> : null}
        </View>
        {busy ? (
          <ActivityIndicator size="small" color={color.ink} />
        ) : (
          <Text style={styles.chevron} importantForAccessibility="no">
            {open === undefined ? '›' : open ? '−' : '+'}
          </Text>
        )}
      </View>
    </Pressable>
  )
}

/** REPLAY and DRILL data is never shown without saying so: stamped, like a copy of a record. */
export function DataTag({
  label,
  style,
  tint = color.ink,
}: {
  label: DataLabel
  style?: StyleProp<ViewStyle>
  /** The ink of the stamp, for when it sits on a coloured ground. */
  tint?: string
}) {
  if (label === 'LIVE') return null
  return (
    <View
      style={[styles.stamp, { borderColor: tint }, style]}
      accessibilityLabel={label === 'REPLAY' ? 'Replay of a recording' : 'Drill'}
    >
      <Text style={[type.stamp, { color: tint }]}>{label}</Text>
    </View>
  )
}

/**
 * The priority of an alarm as a block of its colour carrying its marks, so
 * the colour is never the only thing saying it. It flashes while the alarm sounds.
 */
export function PriorityMark({
  priority,
  sounding = false,
  inverted = false,
  style,
}: {
  priority: Priority
  sounding?: boolean
  /** On a ground that is already the priority colour: swap ink and fill. */
  inverted?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const fill = inverted ? onPriorityColor[priority] : priorityColor[priority]
  const ink = inverted ? priorityColor[priority] : onPriorityColor[priority]
  return (
    <Flash priority={priority} active={sounding} style={[styles.mark, { backgroundColor: fill }, style]}>
      <Text style={[type.stamp, styles.markText, { color: ink }]} importantForAccessibility="no">
        {priorityMark[priority]}
      </Text>
    </Flash>
  )
}

/** CoinGecko's attribution, next to the data it covers, linking to the API page. */
export function Attribution({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${ATTRIBUTION.text}. Opens the CoinGecko API page.`}
      onPress={() => void Linking.openURL(ATTRIBUTION.url)}
      style={[styles.attribution, style]}
    >
      <Text style={type.caption}>
        {ATTRIBUTION.text}. <Text style={styles.link}>{ATTRIBUTION.powered}</Text>
      </Text>
    </Pressable>
  )
}

/** An inline problem with a way out. Never just "something went wrong". */
export function Notice({
  title,
  body,
  action,
  tone = 'problem',
}: {
  title: string
  body?: string
  action?: ReactNode
  tone?: 'problem' | 'info'
}) {
  return (
    <View
      style={[styles.notice, tone === 'problem' && styles.noticeProblem]}
      accessibilityRole={tone === 'problem' ? 'alert' : undefined}
    >
      <Text style={type.heading}>{title}</Text>
      {body ? <Text style={type.bodyDim}>{body}</Text> : null}
      {action ? <View style={styles.noticeAction}>{action}</View> : null}
    </View>
  )
}

/** The heading of a part of the form, under the heavy rule that starts it. */
export function SectionLabel({
  children,
  first,
}: {
  children: string
  /** Nothing above it to stand off from. */ first?: boolean
}) {
  return (
    <View style={[styles.section, first && styles.sectionFirst]}>
      <Text style={type.heading} accessibilityRole="header">
        {children}
      </Text>
    </View>
  )
}

/** One line of a form: the name of a thing, then its value. */
export function Field({
  label,
  value,
  note,
  emphasis,
}: {
  label: string
  value: string
  note?: string
  /** Marks a value the reader should not skim past. */
  emphasis?: boolean
}) {
  return (
    <View
      style={styles.field}
      accessible
      accessibilityLabel={`${label}: ${value}${note ? `, ${note}` : ''}${emphasis ? ', warning' : ''}`}
    >
      <View style={styles.fieldLine}>
        <Text style={[type.label, styles.fieldLabel]}>{label}</Text>
        <Figure style={[type.number, emphasis && styles.fieldEmphasis]}>{value}</Figure>
      </View>
      {note ? <Text style={type.caption}>{note}</Text> : null}
    </View>
  )
}

const SUBSCRIPT = /([₀-₉]+)/
const fromSubscript = (digits: string) =>
  digits
    .split('')
    .map((d) => String(d.charCodeAt(0) - 0x2080))
    .join('')

/**
 * A number set in the figure face. A very small price folds its zeros into a
 * count, 0.0₅1882, and the face has no subscript digits of its own, so the
 * count is set as a small figure instead of falling back to another typeface.
 */
export function Figure({
  children,
  style,
  numberOfLines = 1,
  adjustsFontSizeToFit,
}: {
  children: string
  style?: StyleProp<TextStyle>
  numberOfLines?: number
  adjustsFontSizeToFit?: boolean
}) {
  const flat = StyleSheet.flatten(style) ?? {}
  const size = flat.fontSize ?? 16
  const parts = children.split(SUBSCRIPT)
  return (
    <Text style={style} numberOfLines={numberOfLines} adjustsFontSizeToFit={adjustsFontSizeToFit}>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Text key={i} style={{ fontSize: Math.round(size * 0.58) }}>
            {fromSubscript(part)}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  )
}

/** A blank length of strip, holding the shape of what is loading. */
export function Skeleton({ height, style }: { height: number; style?: StyleProp<ViewStyle> }) {
  return (
    <View
      style={[styles.skeleton, { height }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  )
}

const styles = StyleSheet.create({
  button: {
    minHeight: 52,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radius.control,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    overflow: 'hidden',
  },
  compact: { minHeight: HIT, minWidth: 92, paddingHorizontal: space.md },
  buttonText: { flexShrink: 1, textAlign: 'center' },
  ghostText: { textDecorationLine: 'underline' },
  grow: { flex: 1 },
  pressed: { opacity: 0.72, transform: [{ scale: 0.985 }] },
  rowPressed: { opacity: 0.6 },
  disabled: { opacity: 0.38 },

  actionRow: { paddingHorizontal: space.lg },
  actionLine: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  actionText: { flex: 1, gap: 2 },
  actionLabel: { ...type.body, fontFamily: type.label.fontFamily },
  chevron: { ...type.number, fontSize: 24, lineHeight: 26, color: color.inkFaint, width: 16, textAlign: 'center' },

  stamp: {
    paddingHorizontal: 5,
    paddingTop: 1,
    borderWidth: 1.5,
    borderRadius: 2,
    alignSelf: 'flex-start',
  },
  mark: {
    minWidth: 34,
    height: 24,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 2,
    alignSelf: 'flex-start',
  },
  markText: { fontSize: 17, lineHeight: 20, letterSpacing: 1.5 },

  attribution: { minHeight: HIT, justifyContent: 'center', paddingHorizontal: space.lg },
  link: { color: color.ink, textDecorationLine: 'underline' },

  notice: { backgroundColor: color.paper, padding: space.lg, gap: space.sm },
  noticeProblem: { borderLeftWidth: 4, borderLeftColor: color.ink },
  noticeAction: { paddingTop: space.xs },

  section: {
    marginTop: space.xxl,
    marginHorizontal: space.lg,
    paddingTop: space.sm,
    paddingBottom: space.sm,
    borderTopWidth: 2,
    borderTopColor: color.ink,
  },
  sectionFirst: { marginTop: space.sm },

  field: {
    minHeight: 40,
    justifyContent: 'center',
    paddingVertical: 6,
    marginHorizontal: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  fieldLine: { flexDirection: 'row', alignItems: 'baseline', gap: space.md },
  fieldLabel: { flex: 1 },
  fieldEmphasis: { fontFamily: type.vital.fontFamily, textDecorationLine: 'underline' },

  skeleton: { backgroundColor: color.paper, opacity: 0.6 },
})
