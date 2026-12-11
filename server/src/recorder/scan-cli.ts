// Find what the sentinel caught: `npm run scan -- ../recordings/sentinel-2026-12-10.jsonl`
// Add `--extract <mint> <out.jsonl>` to cut one token out as a replayable clip.
import { readFileSync, writeFileSync } from 'node:fs'
import { parseLines, serialiseClip, splitByToken } from './clip.js'
import { scanClip } from './scan.js'

const args = process.argv.slice(2)
const extractAt = args.indexOf('--extract')
const files = (extractAt === -1 ? args : args.slice(0, extractAt)).filter((a) => !a.startsWith('--'))
if (files.length === 0) {
  console.error('usage: scan <recording.jsonl>... [--extract <mint> <out.jsonl>]')
  process.exit(1)
}

const clips = files.flatMap((file) => splitByToken(parseLines(readFileSync(file, 'utf8'))))
for (const clip of clips) clip.lines.sort((a, b) => a.rt - b.rt)

if (extractAt !== -1) {
  const [mint, out] = args.slice(extractAt + 1)
  const clip = clips.filter((c) => c.summary.address === mint).sort((a, b) => b.lines.length - a.lines.length)[0]
  if (!clip || !out) {
    console.error(`no clip for ${mint}`)
    process.exit(1)
  }
  writeFileSync(out, serialiseClip(clip))
  console.log(`wrote ${clip.lines.length} lines to ${out}`)
  process.exit(0)
}

const usd = (n: number | null) => (n === null ? '-' : `$${Math.round(n).toLocaleString('en-US')}`)
console.log(`${clips.length} tokens`)
for (const clip of clips) {
  const r = scanClip(clip)
  const fall = r.peakReserve > 0 && r.lastReserve !== null ? Math.round((1 - r.lastReserve / r.peakReserve) * 100) : 0
  const priceFall = r.peakPrice > 0 && r.lastPrice !== null ? Math.round((1 - r.lastPrice / r.peakPrice) * 100) : 0
  console.log(
    `\n${r.symbol.padEnd(12)} ${r.mint}  ${new Date(r.startRt).toISOString().slice(11, 19)}Z  ${r.minutes} min  ${r.messages} msgs  reserve ${usd(r.peakReserve)} -> ${usd(r.lastReserve)} (-${fall}%)  price -${priceFall}% from peak  filtered ${r.filteredByDelay}`,
  )
  for (const { atSec, alarm } of r.raised) {
    console.log(`   +${String(atSec).padStart(5)}s  ${alarm.priority.padEnd(6)} ${alarm.title}: ${alarm.explanation}`)
  }
}
