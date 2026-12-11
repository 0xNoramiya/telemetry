import { SeekerConnectButton } from '@solana-mobile/seeker-connect-react-native'
import { Image } from 'expo-image'
import { Redirect, router } from 'expo-router'
import { useEffect, useState } from 'react'
import { KeyboardAvoidingView, StyleSheet, Text, TextInput, View } from 'react-native'
import { Screen } from '@/components/screen'
import { Button, Notice } from '@/components/ui'
import { ApiError } from '@/lib/api'
import { looksLikeAddress } from '@/lib/base58'
import { useSession } from '@/lib/session'
import { color, radius, space, type } from '@/lib/theme'
import { walletAvailability, walletMessage, wasCancelled } from '@/lib/wallet'

/** Admit, step one: whose wallet are we watching? */
export default function Welcome() {
  const { session, connectWallet, observe } = useSession()
  const [observing, setObserving] = useState(false)
  const [address, setAddress] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [wallets, setWallets] = useState<'certified' | 'other' | 'none' | null>(null)
  const [connecting, setConnecting] = useState(false)

  useEffect(() => {
    void walletAvailability().then(setWallets)
  }, [])

  if (session) return <Redirect href="/" />

  const connect = async () => {
    if (connecting) return
    setProblem(null)
    setConnecting(true)
    try {
      await connectWallet()
      router.replace('/admit')
    } catch (error) {
      setProblem(
        wasCancelled(error)
          ? 'Cancelled in the wallet. Nothing was signed.'
          : error instanceof ApiError
            ? error.message
            : walletMessage(error),
      )
    } finally {
      setConnecting(false)
    }
  }

  const startObserving = async () => {
    const value = address.trim()
    if (!looksLikeAddress(value)) {
      setProblem('That does not look like a Solana address. Paste the full address, 32 to 44 characters.')
      return
    }
    setProblem(null)
    try {
      await observe(value)
      router.replace('/admit')
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not start observing that wallet. Try again.')
    }
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <Screen padTop contentStyle={styles.content}>
        {/* A photograph of the thing the app is modelled on. Its background is the page colour, so the strip lies on the page. */}
        <Image
          source={require('@/assets/images/welcome-strip.png')}
          style={styles.strip}
          contentFit="cover"
          accessibilityIgnoresInvertColors
          accessible={false}
        />
        <View style={styles.text}>
          <Text style={type.title} accessibilityRole="header">
            Telemetry
          </Text>
          <Text style={type.display}>A bedside monitor for every token in your wallet.</Text>
          <Text style={type.body}>
            It watches price, pool liquidity and order flow, wakes you when one of them turns, and puts the way out on
            the alarm. You sign every swap in your own wallet.
          </Text>
        </View>

        {problem ? <Notice title="That did not work" body={problem} /> : null}

        <View style={styles.actions}>
          {wallets === 'certified' ? (
            // On a Seeker, the platform's own sign-in button, drawn natively.
            <SeekerConnectButton
              variant="sign-in"
              theme="light"
              enabled={!connecting}
              onPress={() => void connect()}
              style={styles.seekerButton}
              accessibilityRole="button"
              accessibilityLabel="Sign in with Seeker"
              accessibilityHint="Opens the Seeker wallet to sign a sign-in message. No transaction is sent."
            />
          ) : (
            <Button
              label="Connect wallet"
              busyLabel="Waiting for wallet…"
              tone="primary"
              disabled={wallets === 'none'}
              onPress={connect}
              accessibilityHint="Opens your wallet to sign a sign-in message. No transaction is sent."
            />
          )}
          {wallets === 'none' ? (
            <Text style={type.caption}>
              No Solana wallet is installed on this phone. You can still observe any wallet by its address.
            </Text>
          ) : null}
          {observing ? (
            <View style={styles.observe}>
              <Text style={type.label} nativeID="observe-label">
                Wallet address to observe
              </Text>
              <TextInput
                accessibilityLabel="Wallet address to observe"
                accessibilityLabelledBy="observe-label"
                value={address}
                onChangeText={setAddress}
                placeholder="Paste a Solana address"
                placeholderTextColor={color.inkFaint}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                spellCheck={false}
                returnKeyType="go"
                onSubmitEditing={() => void startObserving()}
                style={styles.input}
                selectionColor={color.scrub}
                cursorColor={color.scrub}
                autoFocus
              />
              <Button label="Observe this wallet" busyLabel="Looking it up…" onPress={startObserving} />
              <Text style={type.caption}>
                Read-only. You get the monitor and the alarms. Exiting a position needs the wallet itself.
              </Text>
            </View>
          ) : (
            <Button label="Observe a wallet without connecting" onPress={() => setObserving(true)} />
          )}
          <Button
            label="Pair as a second device"
            tone="ghost"
            onPress={() => router.push('/pair')}
            accessibilityHint="Receive another phone's unanswered HIGH alarms"
          />
        </View>

        <Text style={[type.caption, styles.small]}>
          Alarm limits are starting defaults, not financial advice and not validated clinical thresholds. The alarm
          design is modelled on medical alarm practice; it is not a medical device and claims no standard.
        </Text>
      </Screen>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: color.sheet },
  content: { paddingBottom: space.xl, gap: space.xl, flexGrow: 1 },
  // The photograph is 1168 by 610.
  strip: { width: '100%', aspectRatio: 1168 / 610 },
  text: { paddingHorizontal: space.xl, gap: space.md },
  actions: { paddingHorizontal: space.xl, gap: space.md },
  seekerButton: { height: 56, alignSelf: 'stretch' },
  observe: { gap: space.sm },
  input: {
    ...type.body,
    minHeight: 52,
    borderRadius: radius.control,
    borderWidth: 1.5,
    borderColor: color.ink,
    backgroundColor: color.paper,
    paddingHorizontal: space.md,
  },
  small: { paddingHorizontal: space.xl },
})
