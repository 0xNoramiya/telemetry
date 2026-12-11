import { router } from 'expo-router'
import { memo } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Trace } from '@/components/trace'
import { DataTag, Figure, PriorityMark } from '@/components/ui'
import { pct, price, usd } from '@/lib/format'
import type { Bed, BedStatus } from '@/lib/protocol'
import { useLive } from '@/lib/session'
import { color, GRID, space, statusPriority, type } from '@/lib/theme'

export const STATUS_WORD: Record<BedStatus, string> = {
  stable: 'Stable',
  warming: 'Warming up',
  low: 'Low alarm',
  medium: 'Medium alarm',
  high: 'High alarm',
  technical: 'Leads off',
}

/**
 * One bed on the central station, as one length of strip: who it is and the
 * reading printed along the top, the price trace on the grid under it.
 */
export const BedTile = memo(function BedTile({ bed, sounding }: { bed: Bed; sounding: boolean }) {
  const wave = useLive((s) => s.waves[bed.id])
  const change = bed.vitals.priceChange5m
  const priority = statusPriority[bed.status]

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bed.symbol}${bed.label === 'LIVE' ? '' : `, ${bed.label}`}. ${STATUS_WORD[bed.status]}. Price ${price(bed.vitals.price.value)} dollars, ${change === null ? 'no 5 minute change yet' : `${pct(change, { sign: true })} in 5 minutes`}. Liquidity ${usd(bed.vitals.reserveTop.value)}.`}
      accessibilityHint="Opens the bedside view"
      onPress={() => router.push({ pathname: '/bed/[id]', params: { id: bed.id } })}
      android_ripple={{ color: color.press }}
      style={({ pressed }) => [styles.strip, pressed && styles.pressed]}
    >
      <View style={styles.head}>
        <View style={styles.who}>
          <Text style={styles.symbol} numberOfLines={1}>
            {bed.symbol}
          </Text>
          {priority ? <PriorityMark priority={priority} sounding={sounding} style={styles.mark} /> : null}
          <DataTag label={bed.label} />
        </View>
        <Figure style={[type.vital, styles.price]} adjustsFontSizeToFit>
          {price(bed.vitals.price.value)}
        </Figure>
      </View>
      <View style={styles.printed}>
        <Text
          style={[
            type.print,
            styles.status,
            bed.status === 'stable' && styles.stable,
            priority !== null && styles.alarmed,
          ]}
          numberOfLines={1}
        >
          {STATUS_WORD[bed.status]}
        </Text>
        <Text style={type.print}>5 min {pct(change, { sign: true })}</Text>
        <Text style={type.print}>Liquidity {usd(bed.vitals.reserveTop.value)}</Text>
      </View>
      <Trace values={wave?.price ?? []} endAt={wave?.endAt ?? 0} height={GRID * 7} live={bed.status !== 'technical'} />
    </Pressable>
  )
})

const styles = StyleSheet.create({
  strip: {
    backgroundColor: color.paper,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.paperEdge,
  },
  pressed: { opacity: 0.8 },
  head: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  who: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingBottom: 5 },
  symbol: { ...type.title, fontSize: 26, lineHeight: 28, flexShrink: 1 },
  mark: { alignSelf: 'center', marginTop: 3 },
  price: { flexShrink: 1, textAlign: 'right' },
  printed: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: space.lg,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  status: { flex: 1 },
  stable: { color: color.scrub },
  alarmed: { color: color.ink },
})
