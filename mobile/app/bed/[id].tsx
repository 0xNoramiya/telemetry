import { Redirect, router, Stack, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { Alert, StyleSheet, Text, View } from 'react-native'
import { AlarmRow } from '@/components/alarm-row'
import { STATUS_WORD } from '@/components/bed-tile'
import { LinkStatus } from '@/components/link-status'
import { Screen } from '@/components/screen'
import { Trace } from '@/components/trace'
import { ActionRow, Attribution, Button, DataTag, Field, Figure, Notice, SectionLabel, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { ago, amount, dateTime, pct, price, usd } from '@/lib/format'
import type { Bed, Sourced } from '@/lib/protocol'
import { useBed, useLive, useNow, useSession } from '@/lib/session'
import { color, GRID, space, type } from '@/lib/theme'

/** Bedside: one token, every vital, where each number came from. */
export default function Bedside() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { session } = useSession()
  const bed = useBed(id)
  const wave = useLive((s) => (id ? s.waves[id] : undefined))
  const loaded = useLive((s) => s.loaded)
  const link = useLive((s) => s.link)
  const streamDown = useLive((s) => s.stream !== null && !s.stream.connected)
  const now = useNow()
  const [showSources, setShowSources] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  if (!session) return <Redirect href="/welcome" />

  if (!bed) {
    return (
      <Screen contentStyle={loaded ? styles.pad : undefined}>
        {loaded ? (
          <Notice
            tone="info"
            title="This bed is empty"
            body="The token was discharged, or the recording has been cleared."
            action={<Button label="Back to the monitor" onPress={() => router.replace('/')} />}
          />
        ) : (
          <View style={styles.stack}>
            <Skeleton height={160} />
            <Skeleton height={160} />
            <Skeleton height={160} />
          </View>
        )}
      </Screen>
    )
  }

  const v = bed.vitals
  const alarms = bed.alarms.filter((a) => a.phase !== 'ended')
  const flow = v.flow5m.value
  const net = flow ? flow.buyUsd - flow.sellUsd : null
  const frozen = bed.status === 'technical'
  const canExit = Boolean(session.wallet) && bed.label === 'LIVE' && bed.position !== null && bed.position.amount > 0

  const discharge = () =>
    Alert.alert(
      `Discharge ${bed.symbol}?`,
      'Telemetry stops watching it and its alarms end. You can admit it again at any time.',
      [
        { text: 'Keep monitoring', style: 'cancel' },
        {
          text: 'Discharge',
          style: 'destructive',
          onPress: () => {
            api.discharge(session.token, bed.id).then(
              () => router.replace('/'),
              (error: Error) => setProblem(error.message),
            )
          },
        },
      ],
    )

  const drill = async () => {
    setProblem(null)
    try {
      await api.drill(session.token, 'HIGH', bed.id)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not start the drill.')
    }
  }

  return (
    <Screen
      footer={
        canExit ? (
          <Button
            label={`Exit ${bed.symbol} to USDC`}
            tone="primary"
            onPress={() => router.push({ pathname: '/exit/[mint]', params: { mint: bed.mint } })}
            accessibilityHint="Review a swap to USDC before signing"
          />
        ) : undefined
      }
    >
      <Stack.Screen options={{ title: bed.symbol }} />
      <View style={styles.titleBlock}>
        <View style={styles.titleLine}>
          <Text style={[type.title, styles.name]} numberOfLines={1}>
            {bed.name ?? bed.symbol}
          </Text>
          <DataTag label={bed.label} />
        </View>
        {bed.label === 'REPLAY' && bed.recordedAt ? (
          <Text style={type.body}>
            Recorded {dateTime(bed.recordedAt)}. This is a replay, not what the token is doing now.
          </Text>
        ) : (
          <Text style={type.print}>
            {STATUS_WORD[bed.status]}, admitted {ago(bed.admittedAt, now)}
          </Text>
        )}
      </View>

      {bed.label === 'LIVE' && (link !== 'live' || streamDown) ? <LinkStatus now={now} /> : null}

      {problem ? <Notice title="That did not work" body={problem} /> : null}

      {alarms.length > 0 ? (
        <View style={styles.alarms} accessibilityLiveRegion="assertive">
          {alarms.map((alarm) => (
            <AlarmRow key={alarm.id} alarm={alarm} now={now} showSymbol={false} />
          ))}
        </View>
      ) : null}

      {/* One strip, three channels, the way a recorder prints several leads down one sheet. */}
      <View style={styles.strip}>
        <Vital
          label="Price"
          value={price(v.price.value)}
          unit="US dollars"
          facts={[
            ['5 min', pct(v.priceChange5m, { sign: true })],
            ['24 h', pct(v.priceChange24h.value, { sign: true })],
          ]}
          spoken={`Price ${price(v.price.value)} dollars. ${pct(v.priceChange5m, { sign: true })} in 5 minutes.`}
        >
          <Trace values={wave?.price ?? []} endAt={wave?.endAt ?? 0} height={GRID * 10} live={!frozen} />
        </Vital>

        <Vital
          label="Liquidity"
          value={usd(v.reserveTop.value)}
          unit="in the monitored pool"
          facts={[
            ['5 min', pct(v.reserveChange5m, { sign: true })],
            // CoinGecko refreshes this total less often than a pool's own figure. A total smaller
            // than one of its pools is out of date, so it is left blank rather than shown as fact.
            [
              'All pools',
              usd(
                v.reserveTotal.value !== null &&
                  v.reserveTop.value !== null &&
                  v.reserveTotal.value < v.reserveTop.value
                  ? null
                  : v.reserveTotal.value,
              ),
            ],
          ]}
          spoken={`Liquidity in the monitored pool ${usd(v.reserveTop.value)}. ${pct(v.reserveChange5m, { sign: true })} in 5 minutes.`}
        >
          <Trace values={wave?.reserve ?? []} endAt={wave?.endAt ?? 0} height={GRID * 10} live={!frozen} />
        </Vital>

        <Vital
          label="Net flow"
          value={net === null ? '––' : `${net < 0 ? '−' : '+'}${usd(Math.abs(net))}`}
          unit="buys less sells, 5 min"
          facts={[
            ['Buys', flow ? `${flow.buys}, ${usd(flow.buyUsd)}` : '––'],
            ['Sells', flow ? `${flow.sells}, ${usd(flow.sellUsd)}` : '––'],
          ]}
          spoken={
            net === null
              ? 'No order flow yet.'
              : `Net order flow over 5 minutes: ${net < 0 ? 'minus ' : 'plus '}${usd(Math.abs(net))}.`
          }
        >
          <Trace values={wave?.flow ?? []} endAt={wave?.endAt ?? 0} height={GRID * 10} zeroLine live={!frozen} />
        </Vital>
      </View>
      <Attribution />

      {bed.position ? (
        <>
          <SectionLabel>Your position</SectionLabel>
          <Field label="Holding" value={amount(bed.position.amount)} />
          <Field label="Value" value={usd(bed.position.valueUsd)} />
          <Field label="Share of the monitored pool" value={pct(bed.position.poolSharePct)} />
          {!session.wallet && bed.label === 'LIVE' ? (
            <Text style={[type.caption, styles.aside]}>
              You are observing this wallet. Connect it to exit from here.
            </Text>
          ) : null}
        </>
      ) : null}

      <SectionLabel>Holders and security</SectionLabel>
      <Field label="Top 10 holders own" value={pct(v.top10Pct.value)} />
      <Field label="Holders" value={v.holderCount.value === null ? '––' : amount(v.holderCount.value)} />
      <Field
        label="GeckoTerminal score"
        value={v.security.value?.gtScore == null ? '––' : v.security.value.gtScore.toFixed(0)}
      />
      <Field label="Mint authority" value={authority(v.security.value?.mintAuthority)} />
      <Field label="Freeze authority" value={authority(v.security.value?.freezeAuthority)} />
      <Field
        label="Honeypot"
        value={v.security.value?.honeypot == null ? 'Unknown' : v.security.value.honeypot ? 'Yes' : 'No'}
      />
      <Field
        label="Insiders sold, 10 min"
        value={v.insiderWatch ? pct(v.insiderSold10mPct.value ?? 0) : 'Seeker tier'}
        note={v.insiderWatch ? `${v.insiderCount} ${v.insiderCount === 1 ? 'wallet' : 'wallets'} watched` : undefined}
      />

      {bed.admissionNotes.length > 0 ? (
        <>
          <SectionLabel>Noted at admission</SectionLabel>
          <View style={styles.notes}>
            {bed.admissionNotes.map((note) => (
              <Text key={note} style={type.body}>
                {note}
              </Text>
            ))}
            <Text style={type.caption}>
              These were already true when you admitted the token, so they do not alarm. Alarms mean change.
            </Text>
          </View>
        </>
      ) : null}

      <SectionLabel>This bed</SectionLabel>
      {bed.label === 'LIVE' ? (
        <>
          <ActionRow
            label="Alarm limits"
            note="When each alarm fires for this token"
            onPress={() => router.push({ pathname: '/limits/[id]', params: { id: bed.id } })}
            accessibilityHint="Tune when each alarm fires for this token"
          />
          <ActionRow
            label="Run a HIGH drill on this bed"
            note="A labelled test alarm. Nothing happens to your tokens."
            busyLabel="Starting drill…"
            onPress={drill}
            accessibilityHint="Raises a labelled test alarm. Nothing happens to your tokens."
          />
        </>
      ) : null}
      <ActionRow
        label="Data sources"
        note="The CoinGecko feed behind each number, and how old it is"
        open={showSources}
        onPress={() => setShowSources((s) => !s)}
        accessibilityHint="Lists the CoinGecko feed behind each number and how old it is"
      />
      {showSources ? <Sources bed={bed} now={now} /> : null}
      <View style={styles.discharge}>
        <Button
          label={bed.label === 'REPLAY' ? 'Clear this recording' : `Discharge ${bed.symbol}`}
          tone="ghost"
          onPress={discharge}
        />
      </View>
    </Screen>
  )
}

const authority = (value: string | null | undefined) =>
  value == null
    ? 'Unknown'
    : value === 'no'
      ? 'Renounced'
      : value === 'yes'
        ? 'Active'
        : value.length > 12
          ? `${value.slice(0, 4)}…${value.slice(-4)}`
          : value

function Vital({
  label,
  value,
  unit,
  facts,
  spoken,
  children,
}: {
  label: string
  value: string
  unit: string
  facts: [string, string][]
  spoken: string
  children: React.ReactNode
}) {
  return (
    <View style={styles.vital} accessible accessibilityLabel={spoken}>
      <View style={styles.vitalHead}>
        <View style={styles.vitalName}>
          <Text style={type.heading}>{label}</Text>
          <Text style={type.caption}>{unit}</Text>
        </View>
        <Figure style={[type.vitalLarge, styles.vitalValue]} adjustsFontSizeToFit>
          {value}
        </Figure>
      </View>
      <View style={styles.vitalFacts}>
        {facts.map(([name, fact]) => (
          <Text key={name} style={type.print}>
            {name} <Text style={styles.fact}>{fact}</Text>
          </Text>
        ))}
      </View>
      {children}
    </View>
  )
}

function Sources({ bed, now }: { bed: Bed; now: number }) {
  const v = bed.vitals
  const rows: [string, Sourced<unknown>][] = [
    ['Price', v.price],
    ['24 h change', v.priceChange24h],
    ['Monitored pool liquidity', v.reserveTop],
    ['Liquidity, all pools', v.reserveTotal],
    ['Order flow, 5 min', v.flow5m],
    ['Order flow, 15 min', v.flow15m],
    ['Top 10 holders', v.top10Pct],
    ['Holder count', v.holderCount],
    ['Security flags', v.security],
    ['Insider sales', v.insiderSold10mPct],
  ]
  return (
    <View style={styles.sources}>
      {rows.map(([name, sourced]) => (
        <View key={name} style={styles.source}>
          <Text style={type.label}>{name}</Text>
          <Text style={type.body}>{sourced.source}</Text>
          <Text style={type.caption}>{sourced.at ? `Updated ${ago(sourced.at, now)}` : 'No value yet'}</Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  pad: { paddingHorizontal: space.lg, paddingTop: space.md },
  stack: { gap: 10 },
  titleBlock: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.xs },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  name: { flexShrink: 1 },
  alarms: { gap: 1, paddingBottom: space.md },
  strip: {
    backgroundColor: color.paper,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.paperEdge,
  },
  vital: { paddingTop: space.md },
  vitalHead: { flexDirection: 'row', alignItems: 'flex-end', gap: space.lg, paddingHorizontal: space.lg },
  vitalName: { paddingBottom: 6 },
  vitalValue: { flex: 1, textAlign: 'right' },
  vitalFacts: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: space.lg,
    paddingHorizontal: space.lg,
    paddingBottom: space.sm,
  },
  fact: { color: color.ink },
  aside: { paddingHorizontal: space.lg, paddingTop: space.sm },
  notes: { paddingHorizontal: space.lg, gap: space.sm },
  sources: { backgroundColor: color.paper, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.md },
  source: { gap: 1 },
  discharge: { paddingHorizontal: space.lg, paddingTop: space.lg },
})
