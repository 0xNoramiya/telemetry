import { join } from 'node:path'
import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { AlarmLog } from './alarms/log.js'
import { FcmPush, NoPush, type PushSender } from './alarms/push.js'
import { Siws } from './auth/siws.js'
import { BedManager, type ManagerState } from './beds/manager.js'
import { CgRest } from './cg/rest.js'
import { config } from './config.js'
import { JupiterExit } from './exit/jupiter.js'
import { createApp } from './http/app.js'
import { attachLiveSocket } from './http/live.js'
import { SENTINEL_DEFAULTS, SentinelRecorder } from './recorder/sentinel.js'
import { SolanaRpc } from './rpc/solana.js'
import { readJson, writeJson } from './store/json-file.js'
import { CgSocket } from './stream/cg-socket.js'
import { CreditGovernor, type GovernorState } from './stream/governor.js'
import { StreamHub } from './stream/hub.js'

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`)

const governorPath = join(config.dataDir, 'governor.json')
const statePath = join(config.dataDir, 'state.json')

const governor = new CreditGovernor(config.budgets, Date.now, readJson<GovernorState | undefined>(governorPath, undefined))
const socket = new CgSocket({ apiKey: config.coingeckoKey, log: (l) => log(`[stream] ${l}`) })
const hub = new StreamHub(socket, governor)
const rest = new CgRest(config.coingeckoKey, governor)
const rpc = new SolanaRpc(config.rpcUrl)

let push: PushSender = new NoPush()
if (config.firebaseServiceAccount) {
  try {
    push = await FcmPush.create(config.firebaseServiceAccount)
  } catch (err) {
    log(`FCM disabled: ${(err as Error).message}`)
  }
} else {
  log('FIREBASE_SERVICE_ACCOUNT not set: alarms reach open apps over the live socket only')
}

let saveTimer: NodeJS.Timeout | null = null
const manager = new BedManager({
  hub,
  socket,
  rest,
  rpc,
  governor,
  push,
  log: new AlarmLog(join(config.dataDir, 'alarms.jsonl')),
  logger: log,
  onChange: () => {
    // Coalesce bursts of changes into one write.
    saveTimer ??= setTimeout(() => {
      saveTimer = null
      writeJson(statePath, manager.state())
    }, 500)
  },
})

const recorder = config.recorderEnabled
  ? new SentinelRecorder(hub, rest, governor, { ...SENTINEL_DEFAULTS, dir: config.recordingsDir }, (l) => log(`[recorder] ${l}`))
  : null

socket.on('up', () => log('[stream] up'))
socket.on('down', ({ reason }) => log(`[stream] down: ${reason}`))
socket.start()
await manager.restore(readJson<ManagerState | undefined>(statePath, undefined))
manager.start()
recorder?.start()

const app = createApp({
  config,
  manager,
  siws: new Siws(config.publicUrl),
  rpc,
  jupiter: new JupiterExit(config.jupiterKey),
  governor,
  socket,
  recorder,
  pushEnabled: push.enabled,
})

const server = serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
  log(`Telemetry server listening on :${info.port}`)
  if (!config.adminToken) log('ADMIN_TOKEN not set: /admin/* is disabled')
})
attachLiveSocket(server as Server, manager)

const persist = setInterval(() => writeJson(governorPath, governor.state()), 30_000)
persist.unref()

const shutdown = () => {
  recorder?.stop()
  manager.stop()
  socket.stop()
  writeJson(governorPath, governor.state())
  writeJson(statePath, manager.state())
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2_000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
