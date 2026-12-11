import { SeekerConnectError } from '@solana-mobile/seeker-connect-react-native'
import { Redirect, router, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { Screen } from '@/components/screen'
import { Attribution, Button, Field, Figure, Notice, PriorityMark, SectionLabel, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { base58 } from '@/lib/base58'
import { explorerTx } from '@/lib/config'
import { ago, amount, pct, price, usd } from '@/lib/format'
import type { ExitQuote, ExitResult } from '@/lib/protocol'
import { useLive, useNow, useSession } from '@/lib/session'
import { color, HIT, radius, space, type } from '@/lib/theme'
import { canSignOnly, signExit, walletMessage, wasCancelled } from '@/lib/wallet'

const SHARES = [25, 50, 100] as const
type Share = (typeof SHARES)[number]

/** A quote this far below CoinGecko's price gets a warning before the sign button. */
const GAP_WARN_PCT = -5

type Stage =
  | { name: 'quoting'; previous: ExitQuote | null }
  | { name: 'failed'; message: string }
  | { name: 'ready'; quote: ExitQuote }
  | { name: 'signing'; quote: ExitQuote }
  | { name: 'done'; result: ExitResult; signature: string | null; sentByWallet: boolean }

/** Exit: what you would get, how that compares to the market, and one button to sign. */
export default function Exit() {
  const { mint } = useLocalSearchParams<{ mint: string }>()
  const { session } = useSession()
  const bed = useLive((s) => s.beds.find((b) => b.mint === mint && b.label === 'LIVE'))
  const now = useNow()
  const skew = useLive((s) => s.clockSkew)
  const [share, setShare] = useState<Share>(100)
  const [stage, setStage] = useState<Stage>({ name: 'quoting', previous: null })
  const [notice, setNotice] = useState<string | null>(null)
  const [signOnly, setSignOnly] = useState<boolean | null>(null)
  const request = useRef(0)
  const token = session?.token
  const wallet = session?.wallet

  useEffect(() => {
    void canSignOnly().then(setSignOnly, () => setSignOnly(true))
  }, [])

  /** Fetches a quote and reports the outcome. Callers put the screen into `quoting` first. */
  const loadQuote = useCallback(() => {
    if (!token || !mint || !wallet || signOnly === null) return Promise.resolve()
    const mine = ++request.current
    return api.quote(token, mint, share, !signOnly).then(
      (quote) => {
        if (mine === request.current) setStage({ name: 'ready', quote })
      },
      (error: unknown) => {
        if (mine === request.current)
          setStage({ name: 'failed', message: error instanceof Error ? error.message : 'Could not get a quote.' })
      },
    )
  }, [token, mint, wallet, share, signOnly])

  // First quote, and a new one whenever the share changes.
  useEffect(() => {
    void loadQuote()
  }, [loadQuote])

  const requote = () => {
    setStage({ name: 'quoting', previous: null })
    return loadQuote()
  }

  // A quote is good for seconds. When it lapses, fetch the next one rather than let a stale one be signed.
  // The old numbers stay on screen meanwhile, so the card does not blink every 20 seconds.
  const expiresAt = stage.name === 'ready' ? stage.quote.expiresAt : null
  useEffect(() => {
    if (expiresAt === null) return
    const timer = setTimeout(
      () => {
        setStage((current) => (current.name === 'ready' ? { name: 'quoting', previous: current.quote } : current))
        void loadQuote()
      },
      Math.max(0, expiresAt - (Date.now() + skew)),
    )
    return () => clearTimeout(timer)
  }, [expiresAt, skew, loadQuote])

  if (!session || !mint) return <Redirect href="/welcome" />

  if (!wallet) {
    return (
      <Screen contentStyle={styles.pad}>
        <Notice
          tone="info"
          title="Observed wallets are read-only"
          body="To exit a position, connect the wallet that holds it. Telemetry can only prepare the swap; your wallet signs it."
          action={<Button label="Back" onPress={() => router.back()} />}
        />
      </Screen>
    )
  }

  const symbol = bed?.symbol ?? 'token'

  const sign = async () => {
    if (stage.name !== 'ready' || !token || signOnly === null) return
    const { quote } = stage
    setNotice(null)
    setStage({ name: 'signing', quote })
    let signedByWallet = false
    try {
      const signed = await signExit(quote.transaction, signOnly)
      signedByWallet = true
      if (signed.path === 'execute') {
        const result = await api.execute(token, mint, signed.signedTransaction, quote.requestId)
        setStage({ name: 'done', result, signature: result.signature, sentByWallet: false })
      } else {
        const signature = base58(signed.signature)
        await api.sent(token, mint, signature).catch(() => undefined)
        setStage({
          name: 'done',
          result: { status: 'Success', signature, error: null, outUsdc: null },
          signature,
          sentByWallet: true,
        })
      }
    } catch (error) {
      if (wasCancelled(error)) {
        setNotice('Cancelled in the wallet. Nothing was signed or sent.')
        setStage({ name: 'ready', quote })
      } else if (signedByWallet) {
        setNotice(
          `Your wallet signed, but the swap could not be confirmed: ${error instanceof Error ? error.message : 'the server did not answer.'} It may or may not have gone through. Check your wallet's activity before trying again.`,
        )
        setStage({ name: 'quoting', previous: null })
        void loadQuote()
      } else if (signOnly && error instanceof SeekerConnectError && error.code === 'wallet-error') {
        // The wallet will not sign without sending. That needs a quote on routes with no second signer.
        setNotice(
          'This wallet sends swaps itself rather than handing them back signed. Here is a fresh quote for that route. Sign again to exit.',
        )
        setStage({ name: 'quoting', previous: null })
        setSignOnly(false)
      } else {
        setNotice(walletMessage(error))
        setStage({ name: 'ready', quote })
      }
    }
  }

  if (stage.name === 'done') {
    const ok = stage.result.status === 'Success'
    return (
      <Screen
        contentStyle={styles.doneBody}
        footer={
          <>
            {ok ? null : <Button label="Get a new quote" tone="primary" onPress={requote} />}
            <Button label="Back to the monitor" tone={ok ? 'primary' : 'quiet'} onPress={() => router.replace('/')} />
          </>
        }
      >
        <View accessible accessibilityLiveRegion="polite" style={styles.doneText}>
          <Text style={[type.print, ok ? styles.ok : styles.notOk]}>
            {ok ? (stage.sentByWallet ? 'Sent' : 'Exited') : 'Not exited'}
          </Text>
          <Text style={type.display}>
            {ok
              ? stage.sentByWallet
                ? `Your wallet sent the ${symbol} swap`
                : `Sold ${share}% of your ${symbol}${stage.result.outUsdc !== null ? ` for ${usd(stage.result.outUsdc, { compact: false })} USDC` : ''}`
              : 'The swap did not go through'}
          </Text>
          <Text style={type.body}>
            {ok
              ? stage.sentByWallet
                ? 'It is on its way to the network. Check the transaction to confirm it landed.'
                : 'The swap landed on Solana. Your position updates on the monitor within a few minutes.'
              : (stage.result.error ?? 'Jupiter reported a failure. Your tokens have not moved.')}
          </Text>
        </View>
        {stage.signature ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="View the transaction on Solscan"
            onPress={() => void Linking.openURL(explorerTx(stage.signature ?? ''))}
            style={styles.link}
          >
            <Text style={styles.linkText}>View transaction {stage.signature.slice(0, 8)}… on Solscan</Text>
          </Pressable>
        ) : null}
      </Screen>
    )
  }

  const quote =
    stage.name === 'ready' || stage.name === 'signing' ? stage.quote : stage.name === 'quoting' ? stage.previous : null
  const gapBad = quote?.gapPct != null && quote.gapPct <= GAP_WARN_PCT
  const secondsLeft = quote ? Math.max(0, Math.ceil((quote.expiresAt - now) / 1000)) : 0

  return (
    <Screen
      footer={
        <>
          <Button
            label={
              quote
                ? `Sign in wallet: sell ${share}% for about ${usd(quote.outUsdc, { compact: false })}`
                : 'Sign in wallet'
            }
            busyLabel="Waiting for your wallet…"
            tone={gapBad ? 'danger' : 'primary'}
            disabled={stage.name !== 'ready'}
            onPress={sign}
            accessibilityHint="Opens your wallet to approve the swap"
          />
          <Text style={type.caption}>
            {signOnly === false
              ? 'Your wallet signs and sends this swap itself.'
              : 'Your wallet signs; Jupiter lands the transaction.'}{' '}
            Telemetry never holds your keys or tokens.
          </Text>
        </>
      }
    >
      <SectionLabel first>How much to sell</SectionLabel>
      <View style={styles.shares} accessibilityRole="radiogroup">
        {SHARES.map((value) => {
          const selected = value === share
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, disabled: stage.name === 'signing' }}
              accessibilityLabel={`Sell ${value} percent`}
              disabled={stage.name === 'signing'}
              onPress={() => {
                if (value === share) return
                setStage({ name: 'quoting', previous: null })
                setShare(value)
              }}
              android_ripple={{ color: color.press }}
              style={({ pressed }) => [styles.share, selected && styles.shareOn, pressed && styles.pressed]}
            >
              <Text style={[type.button, { color: selected ? color.paper : color.ink }]}>
                {value === 100 ? 'All' : `${value}%`}
              </Text>
            </Pressable>
          )
        })}
      </View>
      {bed?.position ? (
        <Text style={[type.caption, styles.pad]}>
          You hold {amount(bed.position.amount)} {symbol}
          {bed.position.poolSharePct !== null
            ? `, ${pct(bed.position.poolSharePct)} of the monitored pool's liquidity`
            : ''}
          .
        </Text>
      ) : null}

      {notice ? (
        <View style={styles.notice}>
          <Notice title="The swap did not complete" body={notice} />
        </View>
      ) : null}

      <SectionLabel>Quote</SectionLabel>
      {stage.name === 'quoting' && !stage.previous ? <Skeleton height={300} /> : null}
      {stage.name === 'failed' ? (
        <Notice
          title="No quote"
          body={stage.message}
          action={<Button label="Try again" busyLabel="Quoting…" onPress={requote} />}
        />
      ) : null}
      {quote ? (
        <>
          <View accessible accessibilityLiveRegion="polite" style={styles.receive}>
            <Text style={type.label}>You receive about</Text>
            <Figure style={type.vitalLarge} adjustsFontSizeToFit>
              {usd(quote.outUsdc, { compact: false })}
            </Figure>
            <Text style={type.caption}>USDC, before network fees</Text>
          </View>
          <Field label="Quote price" value={`$${price(quote.impliedPrice)}`} />
          <Field
            label="CoinGecko price"
            value={`$${price(quote.marketPrice.value)}`}
            note={
              quote.marketPrice.at
                ? `${quote.marketPrice.source}, ${ago(quote.marketPrice.at, now)}`
                : quote.marketPrice.source
            }
          />
          <Field label="Quote against market" value={pct(quote.gapPct, { sign: true })} emphasis={gapBad} />
          <Field
            label="Price impact"
            value={pct(quote.priceImpactPct === null ? null : Math.abs(quote.priceImpactPct))}
          />
          <Field label="Route" value={quote.router ?? 'Jupiter'} />
          <Text style={[type.print, styles.pad]}>
            {stage.name === 'signing'
              ? 'Waiting for your wallet.'
              : stage.name === 'quoting'
                ? 'Refreshing the quote…'
                : `Refreshes in ${secondsLeft}s`}
          </Text>
        </>
      ) : null}
      {quote && gapBad ? (
        <View style={styles.warning} accessibilityRole="alert">
          <PriorityMark priority="MEDIUM" />
          <View style={styles.flex}>
            <Text style={type.heading}>This quote is {pct(Math.abs(quote.gapPct ?? 0))} below the market price</Text>
            <Text style={type.bodyDim}>
              That usually means liquidity is thin or leaving. You may get less by waiting, or less by selling now.
              Selling a smaller share moves the price less.
            </Text>
          </View>
        </View>
      ) : null}
      {quote ? <Attribution /> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2 },
  pad: { paddingHorizontal: space.lg, paddingTop: space.md },
  notice: { paddingTop: space.lg },
  shares: { flexDirection: 'row', gap: space.sm, paddingHorizontal: space.lg },
  share: {
    flex: 1,
    minHeight: 52,
    borderRadius: radius.control,
    borderWidth: 1.5,
    borderColor: color.ink,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  shareOn: { backgroundColor: color.ink },
  pressed: { opacity: 0.7 },
  receive: { paddingHorizontal: space.lg, paddingBottom: space.md },
  warning: {
    flexDirection: 'row',
    gap: space.md,
    marginTop: space.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: color.mediumTint,
  },
  doneBody: { padding: space.xl, gap: space.lg, flexGrow: 1, justifyContent: 'center' },
  doneText: { gap: space.sm },
  ok: { color: color.scrub },
  notOk: { color: color.ink },
  link: { minHeight: HIT, justifyContent: 'center' },
  linkText: { ...type.body, textDecorationLine: 'underline' },
})
