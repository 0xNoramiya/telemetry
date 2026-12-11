import { Redirect, router } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Screen } from '@/components/screen'
import { Button, Notice, SectionLabel } from '@/components/ui'
import { api } from '@/lib/api'
import { RAPID_RESPONSE_AFTER_MS } from '@/lib/protocol'
import { useNow, useSession } from '@/lib/session'
import { color, space, type } from '@/lib/theme'

const PERKS: [string, string, string][] = [
  ['Beds', '5', '40'],
  ['Insider watch', '—', 'Dev and top-holder wallets, trade by trade'],
  ['Rapid response', '—', `Unanswered HIGH alarms page a second device after ${RAPID_RESPONSE_AFTER_MS / 1000} s`],
]

/** Seeker tier: what a Seeker Genesis Token unlocks, and the second-device pairing it enables. */
export default function Tier() {
  const { session } = useSession()
  const now = useNow()
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  if (!session) return <Redirect href="/welcome" />
  const seeker = session.tier === 'seeker'

  const makeCode = async () => {
    setProblem(null)
    try {
      setCode(await api.pairCode(session.token))
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not create a pairing code.')
    }
  }

  const live = code && code.expiresAt > now ? code : null

  return (
    <Screen>
      <View style={styles.head}>
        <Text style={type.title}>{seeker ? 'Seeker tier is on' : 'You are on the standard tier'}</Text>
        <Text style={type.bodyDim}>
          {session.tierReason ||
            (session.wallet
              ? 'Seeker tier is for wallets holding a Seeker Genesis Token, the token minted to each Seeker phone, or at least 1,000 SKR.'
              : 'Tier is checked against a connected wallet. Observed wallets are always standard.')}
        </Text>
      </View>

      <SectionLabel>What each tier gets</SectionLabel>
      <View style={styles.tableHead} importantForAccessibility="no-hide-descendants">
        <View style={styles.perkName} />
        <Text style={[type.label, styles.standard]}>Standard</Text>
        <Text style={[type.label, styles.seeker]}>Seeker</Text>
      </View>
      {PERKS.map(([name, standard, seekerPerk]) => (
        <View
          key={name}
          style={styles.perk}
          accessible
          accessibilityLabel={`${name}. Standard: ${standard === '—' ? 'not included' : standard}. Seeker: ${seekerPerk}.`}
        >
          <Text style={[type.heading, styles.perkName]}>{name}</Text>
          <Text style={[type.bodyDim, styles.standard]}>{standard === '—' ? 'No' : standard}</Text>
          <Text style={[type.body, styles.seeker]}>{seekerPerk}</Text>
        </View>
      ))}

      <SectionLabel>Rapid response</SectionLabel>
      <View style={styles.block}>
        <Text style={type.bodyDim}>
          In a hospital, an alarm nobody answers calls someone else. Pair a second phone, yours or a friend’s, and a
          HIGH alarm you have not acknowledged within 60 seconds sounds there too.
        </Text>
        {problem ? <Notice title="No code" body={problem} /> : null}
        {live ? (
          <View
            style={styles.code}
            accessible
            accessibilityLabel={`Pairing code ${live.code.split('').join(' ')}. Expires in ${Math.ceil((live.expiresAt - now) / 60000)} minutes.`}
          >
            <Text style={type.label}>Enter this on the second phone</Text>
            <Text style={styles.codeText}>{live.code}</Text>
            <Text style={type.caption}>
              Expires in {Math.max(1, Math.ceil((live.expiresAt - now) / 60000))} min. Works once.
            </Text>
          </View>
        ) : seeker ? (
          <Button label="Show a pairing code" busyLabel="Creating…" tone="primary" onPress={makeCode} />
        ) : (
          <Text style={type.caption}>
            Creating a pairing code needs Seeker tier. Any phone can be the second device.
          </Text>
        )}
        <Button
          label="Make this phone a second device"
          onPress={() => router.push('/pair')}
          accessibilityHint="Enter a pairing code from another phone"
        />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({
  head: { paddingHorizontal: space.lg, gap: space.sm },
  tableHead: { flexDirection: 'row', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.xs },
  perk: {
    flexDirection: 'row',
    gap: space.md,
    marginHorizontal: space.lg,
    paddingVertical: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.rule,
  },
  perkName: { width: 92 },
  standard: { width: 68 },
  seeker: { flex: 1 },
  block: { paddingHorizontal: space.lg, gap: space.md },
  code: { padding: space.lg, gap: space.sm, alignItems: 'center', backgroundColor: color.paper },
  codeText: { ...type.vitalLarge, letterSpacing: 8 },
})
