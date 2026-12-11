import { Redirect, router } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Screen } from '@/components/screen'
import { Attribution, Button, DataTag, Notice, PriorityMark, SectionLabel, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { ALARM_META, type Alarm, type BurdenReport, type BurdenRow } from '@/lib/protocol'
import { useLive, useSession } from '@/lib/session'
import { color, font, space, type } from '@/lib/theme'

const DAY_MS = 24 * 60 * 60_000
/** Shares of a handful of alarms: whole numbers, not 0.00%. */
const share = (n: number) => `${Math.round(n)}%`

type Load =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; report: BurdenReport; history: Alarm[] }

/**
 * Alarm burden: how often this monitor has interrupted you, and how often it
 * was worth it. An alarm nobody acts on trains you to ignore the next one.
 */
export default function Burden() {
  const { session } = useSession()
  const beds = useLive((s) => s.beds)
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [applied, setApplied] = useState<string[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const token = session?.token

  const fetchReport = useCallback(() => {
    if (!token) return Promise.resolve()
    return Promise.all([api.burden(token), api.history(token)]).then(
      ([report, history]) => setLoad({ state: 'ready', report, history: history.alarms }),
      (error: unknown) =>
        setLoad({ state: 'failed', message: error instanceof Error ? error.message : 'Could not load the report.' }),
    )
  }, [token])

  useEffect(() => {
    void fetchReport()
  }, [fetchReport])

  if (!session || !token) return <Redirect href="/welcome" />

  const refresh = async () => {
    setRefreshing(true)
    await fetchReport()
    setRefreshing(false)
  }

  const apply = async (row: BurdenRow) => {
    const bed = beds.find((b) => b.id === row.bedId)
    if (!bed || !row.suggestion) return
    setProblem(null)
    const { kind, level } = row.suggestion
    try {
      await api.thresholds(token, bed.id, { [kind]: { ...bed.thresholds[kind], level } })
      setApplied((a) => [...a, `${row.mint}${kind}`])
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not change that limit.')
    }
  }

  if (load.state === 'loading') {
    return (
      <Screen contentStyle={styles.loading}>
        <Skeleton height={176} />
        <Skeleton height={120} />
        <Skeleton height={120} />
      </Screen>
    )
  }
  if (load.state === 'failed') {
    return (
      <Screen contentStyle={styles.pad}>
        <Notice
          title="Could not load the report"
          body={load.message}
          action={<Button label="Try again" busyLabel="Loading…" onPress={fetchReport} />}
        />
      </Screen>
    )
  }

  const { report, history } = load
  const { totals } = report
  // A daily rate from less than a day of history is a guess, so until then show only the count.
  const daily = report.observedMs >= DAY_MS
  const rate = (perDay: number) => (daily ? `${perDay.toFixed(1)} a day` : 'under a day of history')

  return (
    <Screen onRefresh={refresh} refreshing={refreshing}>
      <Text style={[type.bodyDim, styles.intro]}>
        {totals.alarms > 0 ? `Since ${dateTime(report.since)}. ` : `The last ${report.days} days. `}
        Drills and replays are not counted: this is only what live data did to you.
      </Text>

      <View style={styles.grid}>
        <Stat label="Alarms" value={String(totals.alarms)} note={rate(totals.alarmsPerDay)} />
        <Stat label="Acknowledged" value={totals.alarms ? share(totals.acknowledgedPct) : '––'} note="you responded" />
        <Stat label="Acted on" value={totals.alarms ? share(totals.actionablePct) : '––'} note="exit within 10 min" />
        <Stat label="Filtered by delay" value={String(totals.filteredByDelay)} note="blips that stayed quiet" />
      </View>

      {problem ? (
        <View style={styles.notice}>
          <Notice title="That did not work" body={problem} />
        </View>
      ) : null}

      {totals.alarms === 0 ? (
        <View style={styles.notice}>
          <Notice
            tone="info"
            title="No live alarms yet"
            body={
              totals.filteredByDelay > 0
                ? `Limits were crossed ${totals.filteredByDelay} times, but never for long enough to alarm. That is the delay doing its job.`
                : 'Nothing has crossed a limit. When alarms do fire, this page shows which ones earned the interruption.'
            }
            action={
              beds.length === 0 ? <Button label="Admit a token" onPress={() => router.push('/admit')} /> : undefined
            }
          />
        </View>
      ) : null}

      {report.rows.length > 0 ? <SectionLabel>By token</SectionLabel> : null}
      {report.rows.map((row) => {
        const done = row.suggestion ? applied.includes(`${row.mint}${row.suggestion.kind}`) : false
        const bedExists = beds.some((b) => b.id === row.bedId)
        return (
          <View key={row.mint} style={styles.token}>
            <View style={styles.tokenHead}>
              <Text style={[styles.symbol, styles.flex]}>{row.symbol}</Text>
              <Text style={type.number}>
                {row.alarms} {row.alarms === 1 ? 'alarm' : 'alarms'}
                {daily ? `, ${row.alarmsPerDay.toFixed(1)} a day` : ''}
              </Text>
            </View>
            <Text style={type.bodyDim}>
              Acknowledged {share(row.acknowledgedPct)}, acted on {share(row.actionablePct)}, {row.filteredByDelay}{' '}
              filtered by delay.
            </Text>
            {Object.entries(row.byKind).map(([kind, counts]) =>
              counts ? (
                <Text key={kind} style={type.caption}>
                  {ALARM_META[kind as keyof typeof ALARM_META].title}: {counts.alarms} raised, {counts.acknowledged}{' '}
                  acknowledged, {counts.actionable} acted on
                </Text>
              ) : null,
            )}
            {row.suggestion ? (
              <View style={styles.suggestion}>
                <Text style={type.label}>Suggestion</Text>
                <Text style={type.body}>{row.suggestion.text}</Text>
                {done ? (
                  <Text style={[type.print, styles.applied]}>Applied.</Text>
                ) : bedExists ? (
                  <Button
                    label={`Set ${ALARM_META[row.suggestion.kind].title} limit to ${row.suggestion.level}${ALARM_META[row.suggestion.kind].unit === '%' ? '%' : ` ${ALARM_META[row.suggestion.kind].unit}`}`}
                    busyLabel="Applying…"
                    onPress={() => apply(row)}
                  />
                ) : (
                  <Text style={type.caption}>This token is no longer on the monitor.</Text>
                )}
              </View>
            ) : null}
          </View>
        )
      })}

      {history.length > 0 ? <SectionLabel>Recent alarms</SectionLabel> : null}
      {history.slice(0, 30).map((alarm) => (
        <View key={alarm.id} style={styles.history}>
          <PriorityMark priority={alarm.priority} />
          <View style={styles.flex}>
            <View style={styles.historyTitle}>
              <Text style={[type.heading, styles.historyName]} numberOfLines={1}>
                <Text style={styles.historySymbol}>{alarm.symbol} </Text>
                {alarm.title}
              </Text>
              <DataTag label={alarm.label} />
            </View>
            <Text style={type.bodyDim}>{alarm.explanation}</Text>
            <Text style={type.print}>
              {dateTime(alarm.raisedAt)},{' '}
              {alarm.exitedAt ? 'exited' : alarm.acknowledgedAt ? 'acknowledged' : 'not acknowledged'}
            </Text>
          </View>
        </View>
      ))}
      {history.length > 0 ? <Attribution /> : null}
    </Screen>
  )
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <View style={styles.stat} accessible accessibilityLabel={`${label.toLowerCase()}: ${value}, ${note}`}>
      <Text style={type.label}>{label}</Text>
      <Text style={type.vitalLarge}>{value}</Text>
      <Text style={type.caption}>{note}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  pad: { paddingHorizontal: space.lg, paddingTop: space.md },
  loading: { gap: 10 },
  intro: { paddingHorizontal: space.lg, paddingBottom: space.lg },
  notice: { paddingTop: space.lg },
  // Four figures on one piece of paper, ruled into quarters like a table on a form.
  grid: { flexDirection: 'row', flexWrap: 'wrap', backgroundColor: color.paper },
  stat: {
    width: '50%',
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: color.rule,
  },
  token: {
    marginHorizontal: space.lg,
    paddingVertical: space.md,
    gap: space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  tokenHead: { flexDirection: 'row', alignItems: 'baseline', gap: space.md },
  symbol: { ...type.title, fontSize: 24, lineHeight: 26 },
  suggestion: { marginTop: space.sm, padding: space.md, gap: space.sm, backgroundColor: color.paper },
  applied: { color: color.scrub },
  history: {
    flexDirection: 'row',
    gap: space.md,
    marginHorizontal: space.lg,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  historyTitle: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  historyName: { flexShrink: 1 },
  historySymbol: { fontFamily: font.condensed, fontSize: 20 },
})
