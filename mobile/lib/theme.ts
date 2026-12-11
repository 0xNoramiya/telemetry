import { Platform, type TextStyle } from 'react-native'
import type { BedStatus, Priority } from './protocol'

/**
 * The app is a chart sheet with telemetry strips mounted on it: the paper a
 * ward prints a rhythm on, tears off and tapes into the notes. Traces and
 * figures are ink. Colour is kept for one job, saying how urgent an alarm is,
 * so a coloured thing on the screen always means "look here".
 */
export const color = {
  /** The page: the pale grey-green of a ward form. */
  sheet: '#E7EBE8',
  /** Strip paper, warmer and brighter than the sheet it lies on. */
  paper: '#FFFCF8',
  paperEdge: '#D9D5CD',
  /** The millimetre grid printed on the strip. */
  grid: 'rgba(219, 96, 82, 0.17)',
  gridBold: 'rgba(219, 96, 82, 0.38)',

  ink: '#161A1A',
  inkDim: '#46504D',
  // 4.6:1 on the sheet. The floor for anything a user has to read.
  inkFaint: '#5F6966',
  rule: '#C5CCC8',
  ruleStrong: '#8F9995',

  /** Theatre green: the one action colour, and the word "stable". */
  scrub: '#0B5F52',
  onScrub: '#FFFFFF',

  // Alarm priorities, after IEC 60601-1-8: red, yellow, cyan.
  high: '#C8102E',
  medium: '#FFC629',
  low: '#35C4E6',
  technical: '#56615F',

  onHigh: '#FFFFFF',
  onMedium: '#1B1600',
  onLow: '#00222B',
  onTechnical: '#FFFFFF',

  // The same priorities as a highlighter would lay them over paper.
  highTint: '#F8D4D6',
  mediumTint: '#FFEFB8',
  lowTint: '#CDEFF8',
  technicalTint: '#D9DFDC',

  press: 'rgba(22, 26, 26, 0.08)',
} as const

export const priorityColor: Record<Priority, string> = {
  HIGH: color.high,
  MEDIUM: color.medium,
  LOW: color.low,
  TECHNICAL: color.technical,
}

export const onPriorityColor: Record<Priority, string> = {
  HIGH: color.onHigh,
  MEDIUM: color.onMedium,
  LOW: color.onLow,
  TECHNICAL: color.onTechnical,
}

export const priorityTint: Record<Priority, string> = {
  HIGH: color.highTint,
  MEDIUM: color.mediumTint,
  LOW: color.lowTint,
  TECHNICAL: color.technicalTint,
}

/**
 * The priority again without colour, the way a monitor prints it in front of
 * an alarm message: three marks, two, one.
 */
export const priorityMark: Record<Priority, string> = {
  HIGH: '!!!',
  MEDIUM: '!!',
  LOW: '!',
  TECHNICAL: '?',
}

/** Which priority a bed's status shows as, if any. */
export const statusPriority: Record<BedStatus, Priority | null> = {
  stable: null,
  warming: null,
  low: 'LOW',
  medium: 'MEDIUM',
  high: 'HIGH',
  technical: 'TECHNICAL',
}

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const
/** Paper has square corners. Only things you press are eased. */
export const radius = { control: 6 } as const

/** Smallest thing a thumb can hit reliably. */
export const HIT = 48
/** One small square of the strip grid. Every fifth line is heavier. */
export const GRID = 8

// Embedded at build time by the expo-font plugin, so there is no load, and no flash of fallback type.
const face = (name: string) => Platform.select({ android: name, default: 'sans-serif' })
const condensed = face('BarlowCondensed_600SemiBold')
const condensedMedium = face('BarlowCondensed_500Medium')
const sans = face('Barlow_400Regular')
const sansMedium = face('Barlow_500Medium')
const sansBold = face('Barlow_600SemiBold')

export const font = { condensed, condensedMedium, sans, sansMedium, sansBold } as const

const figures: TextStyle['fontVariant'] = ['tabular-nums']

/**
 * One family. Barlow Condensed sets the figures and the lines a machine would
 * print along a strip: narrow, so a long price can still be tall. Barlow sets
 * sentences. Weight comes from the file, never from fontWeight, which Android
 * would fake.
 */
export const type = {
  /** The headline of a screen: an alarm's name, the welcome line. */
  display: { fontFamily: condensed, fontSize: 44, lineHeight: 46, color: color.ink },
  title: { fontFamily: condensed, fontSize: 30, lineHeight: 34, color: color.ink },
  heading: { fontFamily: sansBold, fontSize: 17, lineHeight: 22, color: color.ink },
  body: { fontFamily: sans, fontSize: 16, lineHeight: 23, color: color.ink },
  bodyDim: { fontFamily: sans, fontSize: 15, lineHeight: 21, color: color.inkDim },
  caption: { fontFamily: sans, fontSize: 13, lineHeight: 18, color: color.inkFaint },
  /** A field's name, in front of its value. */
  label: { fontFamily: sansMedium, fontSize: 14, lineHeight: 18, color: color.inkDim },
  /** What the recorder prints along the edge of a strip. */
  print: { fontFamily: condensedMedium, fontSize: 15, lineHeight: 18, color: color.inkDim, fontVariant: figures },

  /** The one figure a screen is about. */
  vitalLarge: { fontFamily: condensed, fontSize: 52, lineHeight: 54, color: color.ink, fontVariant: figures },
  vital: { fontFamily: condensed, fontSize: 36, lineHeight: 38, color: color.ink, fontVariant: figures },
  number: { fontFamily: condensedMedium, fontSize: 19, lineHeight: 23, color: color.ink, fontVariant: figures },
  numberSmall: {
    fontFamily: condensedMedium,
    fontSize: 16,
    lineHeight: 20,
    color: color.inkDim,
    fontVariant: figures,
  },

  /** REPLAY, DRILL and the priority marks. */
  stamp: { fontFamily: condensed, fontSize: 14, lineHeight: 16, letterSpacing: 0.8 },
  button: { fontFamily: sansBold, fontSize: 16, lineHeight: 20 },
} as const satisfies Record<string, TextStyle>

/** Entrances ease out, and nothing in the product UI runs past 250 ms. */
export const motion = {
  fast: 120,
  base: 200,
  /** IEC flash rates: HIGH about 2 Hz, MEDIUM about 0.6 Hz, LOW steady. */
  flashHighMs: 250,
  flashMediumMs: 800,
} as const
