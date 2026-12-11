// Standalone sentinel recorder: `npm run recorder`.
// In production the recorder runs inside the server (RECORDER_ENABLED=true) so
// it shares the bed monitor's socket and credit counters.
import { join } from 'node:path'
import { config } from '../config.js'
import { CgRest } from '../cg/rest.js'
import { CgSocket } from '../stream/cg-socket.js'
import { CreditGovernor, type GovernorState } from '../stream/governor.js'
import { StreamHub } from '../stream/hub.js'
import { readJson, writeJson } from '../store/json-file.js'
import { SENTINEL_DEFAULTS, SentinelRecorder } from './sentinel.js'

const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`)
const statePath = join(config.dataDir, 'governor-recorder.json')

const governor = new CreditGovernor(
  { ...config.budgets, daily: Math.max(config.budgets.daily, config.budgets.recorderDaily) },
  Date.now,
  readJson<GovernorState | undefined>(statePath, undefined),
)
const socket = new CgSocket({ apiKey: config.coingeckoKey, log })
const hub = new StreamHub(socket, governor)
const rest = new CgRest(config.coingeckoKey, governor)
const recorder = new SentinelRecorder(hub, rest, governor, { ...SENTINEL_DEFAULTS, dir: config.recordingsDir }, log)

socket.on('up', () => log('stream up'))
socket.on('down', ({ reason }) => log(`stream down: ${reason}`))
socket.start()
recorder.start()

setInterval(() => {
  writeJson(statePath, governor.state())
  const snap = governor.snapshot()
  const s = recorder.status()
  log(
    `credits today ${snap.spent.total} (recorder cap ${snap.budgets.recorderDaily}) | watching ${s.watching.length}/${SENTINEL_DEFAULTS.slots} | admitted ${s.admitted} rejected ${s.rejected} | lines ${s.lines}`,
  )
}, 60_000)

const shutdown = () => {
  recorder.stop()
  socket.stop()
  writeJson(statePath, governor.state())
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
