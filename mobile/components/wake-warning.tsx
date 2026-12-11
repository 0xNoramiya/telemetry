import { useCallback, useEffect, useState } from 'react'
import { AppState, StyleSheet, Text, View } from 'react-native'
import { Button, PriorityMark } from '@/components/ui'
import { openNotificationSettings, readReadiness, requestNotifications } from '@/lib/alarms'
import { color, space, type } from '@/lib/theme'

/**
 * Says so, on the monitor itself, when this phone cannot show or sound an
 * alarm. Without it someone can admit a token, see it being watched, and
 * never learn that nothing will wake them.
 */
export function WakeWarning() {
  const [allowed, setAllowed] = useState<boolean | null>(null)

  const check = useCallback(() => {
    void readReadiness().then(
      (ready) => setAllowed(ready.notifications),
      () => setAllowed(null),
    )
  }, [])

  // The permission can change in Android's settings while we are in the background.
  useEffect(() => {
    check()
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check()
    })
    return () => subscription.remove()
  }, [check])

  if (allowed !== false) return null

  const allow = async () => {
    // Android stops showing its own prompt after two refusals. Its settings page still works.
    if (!(await requestNotifications())) await openNotificationSettings()
    check()
  }

  return (
    <View style={styles.box} accessibilityRole="alert">
      <View style={styles.head}>
        <PriorityMark priority="MEDIUM" />
        <View style={styles.text}>
          <Text style={type.heading}>This phone cannot wake you</Text>
          <Text style={type.bodyDim}>Notifications are off, so no alarm can sound or show on this phone.</Text>
        </View>
      </View>
      <Button label="Allow notifications" tone="primary" onPress={allow} />
    </View>
  )
}

const styles = StyleSheet.create({
  box: {
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    marginBottom: space.sm,
    backgroundColor: color.mediumTint,
    gap: space.md,
  },
  head: { flexDirection: 'row', gap: space.md },
  text: { flex: 1, gap: 2 },
})
