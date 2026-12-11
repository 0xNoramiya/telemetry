import { DefaultTheme, Stack, ThemeProvider, type ErrorBoundaryProps } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { StyleSheet, Text, View } from 'react-native'
import 'react-native-reanimated'
import { AlarmBridge } from '@/components/alarm-bridge'
import { Button } from '@/components/ui'
import { SessionProvider, useSession } from '@/lib/session'
import { color, font, space, type } from '@/lib/theme'

// One theme: a sheet of chart paper. There is no second one to fall out of step with it.
const theme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: color.sheet,
    card: color.sheet,
    border: color.rule,
    text: color.ink,
    primary: color.scrub,
    notification: color.high,
  },
}

/** A screen that throws shows this, not a white rectangle. Alarms keep arriving as notifications. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <View style={styles.crash} accessibilityRole="alert">
      <Text style={type.title}>This screen hit a problem</Text>
      <Text style={type.bodyDim}>
        The monitor is still running on the server and alarms still reach this phone as notifications. Reload the screen
        to carry on.
      </Text>
      <Text style={type.caption}>{error.message}</Text>
      <Button label="Reload this screen" tone="primary" onPress={retry} />
    </View>
  )
}

export default function RootLayout() {
  return (
    <ThemeProvider value={theme}>
      <SessionProvider>
        <Screens />
        <StatusBar style="dark" />
      </SessionProvider>
    </ThemeProvider>
  )
}

function Screens() {
  const { ready } = useSession()
  // Until the stored session has been read there is nothing true to show. The splash colour holds the frame.
  if (!ready) return <View style={styles.blank} />
  return (
    <>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: color.sheet },
          headerTintColor: color.ink,
          headerTitleStyle: { fontFamily: font.condensed, fontSize: 24 },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: color.sheet },
          animation: 'fade_from_bottom',
          animationDuration: 200,
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, animation: 'fade' }} />
        <Stack.Screen name="admit" options={{ title: 'Admit' }} />
        <Stack.Screen name="bed/[id]" options={{ title: 'Bedside' }} />
        <Stack.Screen name="limits/[id]" options={{ title: 'Alarm limits' }} />
        {/* An alarm takes the whole screen and arrives without ceremony. */}
        <Stack.Screen
          name="alarm/[id]"
          options={{ headerShown: false, presentation: 'fullScreenModal', animation: 'fade', animationDuration: 120 }}
        />
        <Stack.Screen name="exit/[mint]" options={{ title: 'Exit position' }} />
        <Stack.Screen name="burden" options={{ title: 'Alarm burden' }} />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        <Stack.Screen name="tier" options={{ title: 'Seeker tier' }} />
        <Stack.Screen name="pair" options={{ title: 'Pair a second device' }} />
      </Stack>
      <AlarmBridge />
    </>
  )
}

const styles = StyleSheet.create({
  blank: { flex: 1, backgroundColor: color.sheet },
  crash: { flex: 1, backgroundColor: color.sheet, justifyContent: 'center', padding: space.xl, gap: space.md },
})
