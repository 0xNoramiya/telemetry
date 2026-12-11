import { Redirect, router } from 'expo-router'
import { useMemo } from 'react'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AlarmRow, isSounding } from '@/components/alarm-row'
import { BedTile } from '@/components/bed-tile'
import { LinkStatus } from '@/components/link-status'
import { Trace } from '@/components/trace'
import { Attribution, Button, Skeleton } from '@/components/ui'
import { WakeWarning } from '@/components/wake-warning'
import { sortAlarms, useLive, useNow, useSession } from '@/lib/session'
import { color, GRID, HIT, space, type } from '@/lib/theme'

/** Central station: every bed at a glance, worst first. */
export default function CentralStation() {
  const { session } = useSession()
  const insets = useSafeAreaInsets()
  const beds = useLive((s) => s.beds)
  const floating = useLive((s) => s.floating)
  const loaded = useLive((s) => s.loaded)
  const now = useNow()

  const alarms = useMemo(() => sortAlarms(beds, floating), [beds, floating])
  const ordered = useMemo(() => {
    const rank = { high: 0, medium: 1, technical: 2, low: 3, warming: 4, stable: 5 } as const
    return [...beds].sort((a, b) => rank[a.status] - rank[b.status] || a.admittedAt - b.admittedAt)
  }, [beds])

  if (!session) return <Redirect href="/welcome" />

  const inUse = beds.filter((b) => b.label === 'LIVE').length
  const full = inUse >= session.bedLimit

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text style={styles.wordmark} accessibilityRole="header">
          Telemetry
        </Text>
        <HeaderLink label="Burden" hint="Opens the alarm burden report" onPress={() => router.push('/burden')} />
        <HeaderLink label="Settings" hint="Opens settings" onPress={() => router.push('/settings')} />
      </View>
      <LinkStatus now={now} />
      <WakeWarning />

      <FlatList
        data={loaded ? ordered : []}
        keyExtractor={(bed) => bed.id}
        renderItem={({ item }) => <BedTile bed={item} sounding={item.alarms.some((a) => isSounding(a, now))} />}
        ItemSeparatorComponent={Gap}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          alarms.length > 0 ? (
            <View style={styles.alarms} accessibilityLiveRegion="assertive">
              {alarms.map((alarm) => (
                <AlarmRow key={alarm.id} alarm={alarm} now={now} brief />
              ))}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          loaded ? (
            <View>
              {/* A length of blank strip: the recorder is running and nothing is connected to it. */}
              <Trace values={[]} endAt={0} height={GRID * 15} live={false} />
              <View style={styles.empty}>
                <Text style={type.title}>No one is on the monitor</Text>
                <Text style={type.bodyDim}>
                  Admit a token from {session.wallet ? 'your wallet' : 'the wallet you are observing'} and Telemetry
                  watches its price, liquidity and order flow, and wakes you when one of them turns.
                </Text>
                <View style={styles.emptyActions}>
                  <Button label="Admit a token" tone="primary" onPress={() => router.push('/admit')} />
                  <Button
                    label="Run a drill first"
                    onPress={() => router.push('/settings')}
                    accessibilityHint="Opens settings, where you can test that alarms reach this phone"
                  />
                </View>
              </View>
            </View>
          ) : (
            <View style={styles.skeletons}>
              <Skeleton height={132} />
              <Skeleton height={132} />
              <Skeleton height={132} />
            </View>
          )
        }
        ListFooterComponent={loaded && beds.length > 0 ? <Attribution /> : undefined}
      />

      {loaded && beds.length > 0 ? (
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
          <Text style={[type.print, styles.count]}>
            {inUse} of {session.bedLimit} beds in use{full ? ', full' : ''}
          </Text>
          <Button
            label="Admit a token"
            tone="primary"
            onPress={() => router.push('/admit')}
            accessibilityHint="Choose tokens to monitor"
          />
        </View>
      ) : null}
    </View>
  )
}

const Gap = () => <View style={styles.gap} />

function HeaderLink({ label, hint, onPress }: { label: string; hint: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.headerLink, pressed && styles.pressed]}
    >
      <Text style={styles.headerLinkText}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.sheet },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: space.lg,
    paddingRight: space.xs,
    paddingTop: space.sm,
  },
  wordmark: { ...type.display, fontSize: 38, lineHeight: 44, flex: 1 },
  headerLink: {
    minHeight: HIT,
    minWidth: HIT,
    paddingHorizontal: space.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerLinkText: { ...type.label, fontSize: 15, color: color.ink },
  pressed: { opacity: 0.6 },
  list: { paddingBottom: space.lg, flexGrow: 1 },
  alarms: { gap: 1, paddingBottom: space.md },
  gap: { height: 10 },
  empty: { paddingHorizontal: space.lg, paddingTop: space.xl, gap: space.md },
  emptyActions: { gap: space.sm, paddingTop: space.sm },
  skeletons: { gap: 10 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.ruleStrong,
    backgroundColor: color.sheet,
  },
  count: { flex: 1 },
})
