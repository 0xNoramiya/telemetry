import { useEffect, type ReactNode } from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated'
import type { Priority } from '@/lib/protocol'
import { motion } from '@/lib/theme'

interface Props {
  /** What the alarm sounds as. Null or a quiet alarm holds steady. */
  priority: Priority | null
  /** False when the alarm is acknowledged, latched or silenced: lit, but still. */
  active?: boolean
  style?: StyleProp<ViewStyle>
  children?: ReactNode
}

/**
 * The visual alarm signal: HIGH flashes fast, MEDIUM flashes slowly, LOW is
 * steady. The flash is a dip in opacity on a small element, never a
 * full-screen strobe, and it holds steady for anyone who asked for reduced motion.
 */
export function Flash({ priority, active = true, style, children }: Props) {
  const opacity = useSharedValue(1)
  const reduceMotion = useReducedMotion()
  const period = priority === 'HIGH' ? motion.flashHighMs : priority === 'MEDIUM' ? motion.flashMediumMs : 0

  useEffect(() => {
    cancelAnimation(opacity)
    opacity.value = 1
    if (period === 0 || !active || reduceMotion) return
    opacity.value = withRepeat(
      withSequence(
        withTiming(0.25, { duration: period, easing: Easing.inOut(Easing.quad) }),
        withTiming(1, { duration: period, easing: Easing.inOut(Easing.quad) }),
      ),
      -1,
    )
    return () => cancelAnimation(opacity)
  }, [period, active, reduceMotion, opacity])

  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  return <Animated.View style={[style, animated]}>{children}</Animated.View>
}
