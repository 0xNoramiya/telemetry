import { Redirect, router } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { FlatList, KeyboardAvoidingView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Attribution, Button, DataTag, Notice, SectionLabel, Skeleton } from '@/components/ui'
import { requestNotifications } from '@/lib/alarms'
import { api, type ReplayClip } from '@/lib/api'
import { looksLikeAddress } from '@/lib/base58'
import { amount, dateTime, shortAddress, usd } from '@/lib/format'
import type { Holding } from '@/lib/protocol'
import { useLive, useSession } from '@/lib/session'
import { color, radius, space, type } from '@/lib/theme'

type Load = { state: 'loading' } | { state: 'failed'; message: string } | { state: 'ready'; holdings: Holding[] }

/** Admit, step two: which of this wallet's tokens go on the monitor. */
export default function Admit() {
  const { session } = useSession()
  const insets = useSafeAreaInsets()
  const beds = useLive((s) => s.beds)
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const [refreshing, setRefreshing] = useState(false)
  const [clips, setClips] = useState<ReplayClip[]>([])
  const [mint, setMint] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const token = session?.token

  const fetchHoldings = useCallback(() => {
    if (!token) return Promise.resolve()
    return api.holdings(token).then(
      (result) => setLoad({ state: 'ready', holdings: result.holdings }),
      (error: unknown) =>
        setLoad({ state: 'failed', message: error instanceof Error ? error.message : 'Could not read the wallet.' }),
    )
  }, [token])

  useEffect(() => {
    void fetchHoldings()
    void api.clips().then(
      (r) => setClips(r.clips),
      () => undefined,
    )
  }, [fetchHoldings])

  if (!session || !token) return <Redirect href="/welcome" />

  const liveBeds = beds.filter((b) => b.label === 'LIVE')
  const bedFor = (m: string) => liveBeds.find((b) => b.mint === m)
  const full = liveBeds.length >= session.bedLimit

  const admit = async (address: string) => {
    setProblem(null)
    try {
      await api.admit(token, address)
      // The moment the permission makes sense: there is now something to be woken about.
      // Android shows its prompt only while it is still undecided; otherwise this does nothing.
      void requestNotifications().catch(() => undefined)
      return true
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not admit that token.')
      return false
    }
  }

  const discharge = async (bedId: string) => {
    setProblem(null)
    try {
      await api.discharge(token, bedId)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not discharge that bed.')
    }
  }

  const admitByAddress = async () => {
    const value = mint.trim()
    if (!looksLikeAddress(value)) {
      setProblem('That does not look like a token address. Paste the full mint address.')
      return
    }
    if (await admit(value)) setMint('')
  }

  const replay = async (clip: ReplayClip) => {
    setProblem(null)
    try {
      const { bedId } = await api.replay(token, clip.id)
      router.replace({ pathname: '/bed/[id]', params: { id: bedId } })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not start that recording.')
    }
  }

  const refresh = async () => {
    setRefreshing(true)
    await fetchHoldings()
    setRefreshing(false)
  }

  const all = load.state === 'ready' ? load.holdings : []
  // A wallet collects airdropped tokens nobody trades. Listing a hundred of them buried everything below the list.
  const holdings = all.filter((h) => h.monitorable || liveBeds.some((b) => b.mint === h.mint))
  const unlisted = all.length - holdings.length

  return (
    <KeyboardAvoidingView style={styles.root} behavior="padding">
      <FlatList
        data={holdings}
        keyExtractor={(h) => h.mint}
        onRefresh={load.state === 'ready' ? refresh : undefined}
        refreshing={refreshing}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View>
            <View style={styles.summary}>
              <Text style={type.title}>
                {session.wallet ? 'Wallet' : 'Observing'} {shortAddress(session.wallet ?? session.observing ?? '')}
              </Text>
              <Text style={type.print}>
                {liveBeds.length} of {session.bedLimit} beds in use,{' '}
                {session.tier === 'seeker' ? 'Seeker tier' : 'standard tier'}
              </Text>
            </View>
            {problem ? <Notice title="That did not work" body={problem} /> : null}
            {full ? (
              <Notice
                tone="info"
                title="Every bed is in use"
                body={
                  session.tier === 'seeker'
                    ? 'Discharge a token to admit another.'
                    : 'Discharge a token to admit another. Seeker Genesis Token holders get 40 beds.'
                }
              />
            ) : null}
            <SectionLabel>Tokens in this wallet</SectionLabel>
            {load.state === 'loading' ? (
              <View style={styles.skeletons}>
                <Skeleton height={72} />
                <Skeleton height={72} />
                <Skeleton height={72} />
                <Skeleton height={72} />
              </View>
            ) : null}
            {load.state === 'failed' ? (
              <Notice
                title="Could not read the wallet"
                body={load.message}
                action={<Button label="Try again" busyLabel="Reading…" onPress={fetchHoldings} />}
              />
            ) : null}
            {load.state === 'ready' && all.length === 0 ? (
              <Notice
                tone="info"
                title="No tokens found"
                body="This wallet holds no tokens right now. You can still admit any Solana token by its address below, or play a recording."
              />
            ) : null}
          </View>
        }
        renderItem={({ item }) => {
          const bed = bedFor(item.mint)
          return (
            <View style={styles.row}>
              <View style={styles.rowBody}>
                <Text style={styles.symbol} numberOfLines={1}>
                  {item.symbol}
                </Text>
                <Text style={type.print} numberOfLines={1}>
                  {amount(item.amount)} worth {usd(item.valueUsd)}
                </Text>
                <Text style={type.caption} numberOfLines={1}>
                  {item.monitorable
                    ? `Liquidity, all pools ${usd(item.reserveUsd)}`
                    : 'No pool on CoinGecko, so nothing to monitor'}
                </Text>
              </View>
              {bed ? (
                <Button
                  compact
                  tone="ghost"
                  label="Discharge"
                  busyLabel="Discharging…"
                  accessibilityLabel={`Discharge ${item.symbol}`}
                  onPress={() => discharge(bed.id)}
                  accessibilityHint={`Stops monitoring ${item.symbol}`}
                />
              ) : item.monitorable ? (
                <Button
                  compact
                  label="Admit"
                  busyLabel="Admitting…"
                  accessibilityLabel={`Admit ${item.symbol}`}
                  disabled={full}
                  onPress={() => admit(item.mint)}
                  accessibilityHint={`Starts monitoring ${item.symbol}`}
                />
              ) : null}
            </View>
          )
        }}
        ListFooterComponent={
          <View>
            {unlisted > 0 ? (
              <Text style={[type.caption, styles.pad]}>
                {unlisted} more {unlisted === 1 ? 'token' : 'tokens'} in this wallet {unlisted === 1 ? 'has' : 'have'}{' '}
                no pool on CoinGecko, so there is nothing to monitor.
              </Text>
            ) : null}
            {load.state === 'ready' && holdings.length > 0 ? <Attribution /> : null}
            <SectionLabel>Admit by address</SectionLabel>
            <View style={styles.byAddress}>
              <Text style={type.bodyDim} nativeID="mint-label">
                Any Solana token, whether or not this wallet holds it.
              </Text>
              <TextInput
                accessibilityLabel="Token mint address"
                accessibilityLabelledBy="mint-label"
                value={mint}
                onChangeText={setMint}
                placeholder="Token mint address"
                placeholderTextColor={color.inkFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                returnKeyType="go"
                onSubmitEditing={() => void admitByAddress()}
                style={styles.input}
                selectionColor={color.scrub}
                cursorColor={color.scrub}
              />
              <Button label="Admit this token" busyLabel="Admitting…" disabled={full} onPress={admitByAddress} />
            </View>

            <SectionLabel>Play a recording</SectionLabel>
            <View style={styles.byAddress}>
              <Text style={type.bodyDim}>
                Real streams, recorded earlier and played back through the same alarm engine. Everything from a
                recording is marked REPLAY with the date it happened.
              </Text>
              {clips.length === 0 ? <Text style={type.caption}>No recordings are loaded on this server.</Text> : null}
            </View>
            {clips.map((clip) => (
              <View key={clip.id} style={styles.row}>
                <View style={styles.rowBody}>
                  <View style={styles.clipTitle}>
                    <Text style={styles.symbol}>{clip.symbol}</Text>
                    <DataTag label="REPLAY" />
                  </View>
                  <Text style={type.bodyDim}>{clip.description}</Text>
                  <Text style={type.print}>
                    Recorded {dateTime(clip.recordedAt)}, {Math.max(1, Math.round(clip.durationSec / 60))} min
                  </Text>
                </View>
                <Button
                  compact
                  label="Play"
                  busyLabel="Loading…"
                  onPress={() => replay(clip)}
                  accessibilityHint={`Replays the ${clip.symbol} recording`}
                />
              </View>
            ))}
          </View>
        }
      />
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
        <Button label="Go to the monitor" tone="primary" onPress={() => router.replace('/')} />
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.sheet },
  list: { paddingBottom: space.xl },
  summary: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: 2 },
  pad: { paddingHorizontal: space.lg, paddingTop: space.md },
  skeletons: { gap: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.lg,
    paddingVertical: space.md,
    minHeight: 72,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.rule,
  },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  symbol: { ...type.title, fontSize: 24, lineHeight: 26 },
  clipTitle: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  byAddress: { paddingHorizontal: space.lg, gap: space.md },
  input: {
    ...type.body,
    minHeight: 52,
    borderRadius: radius.control,
    borderWidth: 1.5,
    borderColor: color.ink,
    backgroundColor: color.paper,
    paddingHorizontal: space.md,
  },
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.ruleStrong,
    backgroundColor: color.sheet,
  },
})
