import { router } from 'expo-router'
import { useState } from 'react'
import { KeyboardAvoidingView, StyleSheet, Text, TextInput, View } from 'react-native'
import { Screen } from '@/components/screen'
import { Button, Notice } from '@/components/ui'
import { PUSH_BUILT_IN, pushToken, requestNotifications } from '@/lib/alarms'
import { api } from '@/lib/api'
import { shortAddress } from '@/lib/format'
import { color, radius, space, type } from '@/lib/theme'

/** Make this phone the one that gets called when another phone's HIGH alarm goes unanswered. */
export default function Pair() {
  const [code, setCode] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [paired, setPaired] = useState<{ wallet: string | null } | null>(null)

  const submit = async () => {
    setProblem(null)
    if (!/^\d{6}$/.test(code)) {
      setProblem('The code is 6 digits. It is shown on the first phone under Settings, Seeker tier.')
      return
    }
    if (!(await requestNotifications())) {
      setProblem(
        'This phone needs notifications allowed before it can receive alarms. Allow them in Android settings, then try again.',
      )
      return
    }
    const address = await pushToken()
    if (!address) {
      setProblem(
        'This phone could not register for push messages. Check that Google Play services is available and you are online.',
      )
      return
    }
    try {
      setPaired(await api.pair(code, address))
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Pairing failed. Try a fresh code.')
    }
  }

  if (!PUSH_BUILT_IN) {
    return (
      <Screen contentStyle={styles.body}>
        <Notice
          tone="info"
          title="This build cannot be a second device"
          body="A second device is reached by push message while its app is closed, and this build was made without push messaging. Install a build that includes it."
          action={<Button label="Back" onPress={() => router.back()} />}
        />
      </Screen>
    )
  }

  if (paired) {
    return (
      <Screen contentStyle={styles.body} footer={<Button label="Done" tone="primary" onPress={() => router.back()} />}>
        <View accessible accessibilityLiveRegion="polite" style={styles.text}>
          <Text style={[type.print, styles.on]}>Paired</Text>
          <Text style={type.display}>This phone is on call</Text>
          <Text style={type.body}>
            If {paired.wallet ? `wallet ${shortAddress(paired.wallet)}` : 'the paired wallet'} gets a HIGH alarm and
            nobody acknowledges it within 60 seconds, it sounds here. Keep notifications on and battery optimisation off
            for Telemetry.
          </Text>
        </View>
      </Screen>
    )
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <Screen
        contentStyle={styles.body}
        footer={<Button label="Pair this phone" busyLabel="Pairing…" tone="primary" onPress={submit} />}
      >
        <View style={styles.text}>
          <Text style={type.title}>Enter the pairing code</Text>
          <Text style={type.bodyDim}>
            On the first phone, open Settings, then Seeker tier, and show a pairing code. It works once and lasts 10
            minutes.
          </Text>
        </View>
        <Text style={type.label} nativeID="code-label">
          6 digit code
        </Text>
        <TextInput
          accessibilityLabel="6 digit pairing code"
          accessibilityLabelledBy="code-label"
          value={code}
          onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          returnKeyType="done"
          onSubmitEditing={() => void submit()}
          style={styles.input}
          selectionColor={color.scrub}
          cursorColor={color.scrub}
        />
        {problem ? <Notice title="Not paired" body={problem} /> : null}
      </Screen>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: color.sheet },
  body: { padding: space.lg, gap: space.md },
  text: { gap: space.sm },
  on: { color: color.scrub },
  input: {
    ...type.vitalLarge,
    minHeight: 76,
    borderRadius: radius.control,
    borderWidth: 1.5,
    borderColor: color.ink,
    backgroundColor: color.paper,
    paddingHorizontal: space.lg,
    letterSpacing: 8,
    textAlign: 'center',
  },
})
