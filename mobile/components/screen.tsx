import type { ReactNode } from 'react'
import { RefreshControl, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { color, space } from '@/lib/theme'

interface Props {
  children: ReactNode
  /** Pinned under the scrolling content: the actions a thumb needs. */
  footer?: ReactNode
  /** Screens without a navigation header pad for the status bar themselves. */
  padTop?: boolean
  scroll?: boolean
  onRefresh?: () => void
  refreshing?: boolean
  contentStyle?: StyleProp<ViewStyle>
}

export function Screen({
  children,
  footer,
  padTop = false,
  scroll = true,
  onRefresh,
  refreshing = false,
  contentStyle,
}: Props) {
  const insets = useSafeAreaInsets()
  const bottom = Math.max(insets.bottom, space.lg)
  return (
    <View style={[styles.root, padTop && { paddingTop: insets.top }]}>
      {scroll ? (
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.content, !footer && { paddingBottom: bottom }, contentStyle]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            onRefresh ? (
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={color.inkDim}
                colors={[color.scrub]}
                progressBackgroundColor={color.paper}
              />
            ) : undefined
          }
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.flex, contentStyle]}>{children}</View>
      )}
      {footer ? <View style={[styles.footer, { paddingBottom: bottom }]}>{footer}</View> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.sheet },
  flex: { flex: 1 },
  content: { paddingBottom: space.xl },
  footer: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.ruleStrong,
    backgroundColor: color.sheet,
  },
})
