import { Canvas, Circle, Group, Line, Path, Skia, vec } from '@shopify/react-native-skia'
import { useEffect, useMemo, useState } from 'react'
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native'
import { Easing, useDerivedValue, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { PULSE_MS } from '@/lib/protocol'
import { color, GRID } from '@/lib/theme'

interface Props {
  values: (number | null)[]
  /** Unix ms of the last value. A new one means a new point has arrived. */
  endAt: number
  /** The pen. Ink, unless there is a reason. */
  stroke?: string
  /** A whole number of grid squares, so the paper ends on a line. */
  height: number
  /** Draw a hairline at zero, for a trace that swings both ways. */
  zeroLine?: boolean
  strokeWidth?: number
  /** Frozen traces (a finished replay) do not sweep. */
  live?: boolean
}

const HEAD = 3
/** Where the pen sits: in line with the text margin, so its dot is whole. */
const PEN = 16
const PAD_Y = 8
/**
 * The least the vertical scale covers, as a fraction of the level. Without it
 * the scale fits whatever moved, and a 0.05% wobble draws like a cliff.
 */
const MIN_SPAN = 0.01

/** The strip's printed grid: a fine line every square, a heavier one every fifth. */
function gridPaths(width: number, height: number) {
  const fine = Skia.PathBuilder.Make()
  const bold = Skia.PathBuilder.Make()
  for (let i = 0, x = 0; x <= width; i++, x += GRID) {
    const to = i % 5 === 0 ? bold : fine
    to.moveTo(x + 0.5, 0)
    to.lineTo(x + 0.5, height)
  }
  for (let i = 0, y = 0; y <= height; i++, y += GRID) {
    const to = i % 5 === 0 ? bold : fine
    to.moveTo(0, y + 0.5)
    to.lineTo(width, y + 0.5)
  }
  return { fine: fine.detach(), bold: bold.detach() }
}

/**
 * One length of telemetry strip: gridded paper and the trace a pen leaves on
 * it. New points sweep in from the right at a constant rate, the way paper
 * moves under a pen: the newest segment is revealed over one pulse interval
 * instead of jumping. With no values it is blank paper.
 */
export function Trace({
  values,
  endAt,
  stroke = color.ink,
  height,
  zeroLine = false,
  strokeWidth = 1.6,
  live = true,
}: Props) {
  const [width, setWidth] = useState(0)
  const reduceMotion = useReducedMotion()
  const progress = useSharedValue(1)

  const onLayout = (event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width))

  const grid = useMemo(() => (width > 0 ? gridPaths(width, height) : null), [width, height])

  const geometry = useMemo(() => {
    const n = values.length
    const drawable = width - PEN - HEAD
    if (n < 2 || drawable <= 0) return null
    let min = Number.POSITIVE_INFINITY
    let max = Number.NEGATIVE_INFINITY
    for (const v of values) {
      if (v === null) continue
      if (v < min) min = v
      if (v > max) max = v
    }
    if (min === Number.POSITIVE_INFINITY) return null
    if (zeroLine) {
      min = Math.min(min, 0)
      max = Math.max(max, 0)
    } else {
      const mid = (min + max) / 2
      const least = Math.abs(mid) * MIN_SPAN
      if (max - min < least) {
        min = mid - least / 2
        max = mid + least / 2
      }
    }
    // A flat line sits in the middle rather than on the floor.
    const range = max - min || Math.abs(max) || 1
    const lo = max === min ? min - range / 2 : min
    const step = drawable / (n - 1)
    const y = (v: number) => PAD_Y + (1 - (v - lo) / range) * (height - PAD_Y * 2)

    const builder = Skia.PathBuilder.Make()
    let pen = false
    let lastY: number | null = null
    let prevY: number | null = null
    for (let i = 0; i < n; i++) {
      const v = values[i]
      if (v === null || v === undefined) {
        pen = false
        continue
      }
      const py = y(v)
      if (pen) builder.lineTo(i * step, py)
      else builder.moveTo(i * step, py)
      pen = true
      prevY = lastY
      lastY = py
    }
    const hasHead = values[n - 1] !== null && lastY !== null
    return { path: builder.detach(), step, lastY, prevY: prevY ?? lastY, hasHead, zeroY: zeroLine ? y(0) : null }
  }, [values, width, height, zeroLine])

  useEffect(() => {
    if (reduceMotion || !live) {
      progress.value = 1
      return
    }
    progress.value = 0
    progress.value = withTiming(1, { duration: PULSE_MS, easing: Easing.linear })
  }, [endAt, reduceMotion, live, progress])

  const step = geometry?.step ?? 0
  const lastY = geometry?.lastY ?? 0
  const prevY = geometry?.prevY ?? 0
  const transform = useDerivedValue(() => [{ translateX: (1 - progress.value) * step }])
  const headY = useDerivedValue(() => prevY + (lastY - prevY) * progress.value)

  return (
    <View
      onLayout={onLayout}
      style={[styles.box, { height }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {grid ? (
        <Canvas style={StyleSheet.absoluteFill}>
          <Path path={grid.fine} color={color.grid} style="stroke" strokeWidth={1} />
          <Path path={grid.bold} color={color.gridBold} style="stroke" strokeWidth={1} />
          {geometry && geometry.zeroY !== null ? (
            <Line
              p1={vec(0, geometry.zeroY)}
              p2={vec(width, geometry.zeroY)}
              color={color.ruleStrong}
              strokeWidth={1}
            />
          ) : null}
          {geometry ? (
            <Group clip={Skia.XYWHRect(0, 0, width - PEN, height)}>
              <Group transform={transform}>
                <Path
                  path={geometry.path}
                  color={stroke}
                  style="stroke"
                  strokeWidth={strokeWidth}
                  strokeJoin="round"
                  strokeCap="round"
                />
              </Group>
            </Group>
          ) : null}
          {geometry?.hasHead ? <Circle cx={width - PEN} cy={headY} r={HEAD} color={stroke} /> : null}
        </Canvas>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  box: { alignSelf: 'stretch', overflow: 'hidden', backgroundColor: color.paper },
})
