import { StyleSheet, Text, View } from 'react-native'
import { PriorityMark } from '@/components/ui'
import { ago, clock } from '@/lib/format'
import { useLive } from '@/lib/session'
import { color, space, type } from '@/lib/theme'

/**
 * Two links can fail: this phone to our server, and our server to CoinGecko.
 * A monitor that has lost its leads must say so, loudly and specifically,
 * rather than keep showing old numbers as if they were current.
 */
export function LinkStatus({ now }: { now: number }) {
  const link = useLive((s) => s.link)
  const loaded = useLive((s) => s.loaded)
  const stream = useLive((s) => s.stream)

  if (link !== 'live') {
    return (
      <View style={styles.fault} accessibilityRole="alert">
        <PriorityMark priority="TECHNICAL" />
        <View style={styles.faultText}>
          <Text style={type.heading}>{link === 'connecting' && !loaded ? 'Connecting' : 'Reconnecting'}</Text>
          <Text style={type.bodyDim}>
            {loaded
              ? 'Lost the connection to Telemetry. These numbers are frozen until it returns.'
              : 'Reaching the Telemetry server…'}
          </Text>
        </View>
      </View>
    )
  }
  if (stream && !stream.connected) {
    return (
      <View style={styles.fault} accessibilityRole="alert">
        <PriorityMark priority="TECHNICAL" />
        <View style={styles.faultText}>
          <Text style={type.heading}>Leads off</Text>
          <Text style={type.bodyDim}>
            No data from CoinGecko since {stream.downSince ? clock(stream.downSince) : 'the stream dropped'}.
            Reconnecting. Alarms cannot fire on data we do not have.
          </Text>
        </View>
      </View>
    )
  }
  return (
    <View style={styles.line}>
      <View style={styles.lamp} />
      <Text style={type.print}>Monitoring, last data {ago(stream?.lastDataAt, now)}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
  },
  lamp: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.scrub },
  fault: {
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    marginBottom: space.sm,
    backgroundColor: color.technicalTint,
  },
  faultText: { flex: 1, gap: 2 },
})
