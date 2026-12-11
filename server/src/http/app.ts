import { timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import bs58 from 'bs58'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import type { Siws } from '../auth/siws.js'
import { checkTier } from '../auth/tier.js'
import { BedError, type BedManager } from '../beds/manager.js'
import type { Config } from '../config.js'
import { ExitError, type JupiterExit } from '../exit/jupiter.js'
import { ATTRIBUTION, type Priority, type Thresholds } from '../protocol.js'
import { listClips, loadClip } from '../recorder/clip.js'
import { startReplay } from '../recorder/replay.js'
import type { SentinelRecorder } from '../recorder/sentinel.js'
import type { SolanaRpc } from '../rpc/solana.js'
import type { CgSocket } from '../stream/cg-socket.js'
import type { CreditGovernor } from '../stream/governor.js'
import { RateLimiter } from './rate-limit.js'

export interface AppDeps {
  config: Config
  manager: BedManager
  siws: Siws
  rpc: SolanaRpc
  jupiter: JupiterExit
  governor: CreditGovernor
  socket: CgSocket
  recorder: SentinelRecorder | null
  pushEnabled: boolean
}

type Vars = { Variables: { account: string } }

const isAddress = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length < 32 || value.length > 44) return false
  try {
    return bs58.decode(value).length === 32
  } catch {
    return false
  }
}

const clientIp = (c: Context) => c.req.header('fly-client-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'

export function createApp(deps: AppDeps) {
  const { manager, config } = deps
  const app = new Hono<Vars>()
  const clipsDir = join(config.recordingsDir, 'sample')
  const authLimit = new RateLimiter(20, 60_000)
  const admitLimit = new RateLimiter(30, 60_000)

  app.use('*', cors())

  app.onError((err, c) => {
    if (err instanceof BedError) return c.json({ error: err.message }, err.status as 400)
    if (err instanceof ExitError) return c.json({ error: err.message }, 422)
    console.error(err)
    return c.json({ error: 'Something went wrong on our side. Try again.' }, 500)
  })

  const body = async <T>(c: Context): Promise<Partial<T>> => {
    try {
      return (await c.req.json()) as Partial<T>
    } catch {
      return {}
    }
  }

  const id = (c: Context): string => {
    const value = c.req.param('id')
    if (!value) throw new BedError('Missing id.')
    return value
  }

  const bearer = (c: Context) => c.req.header('authorization')?.replace(/^Bearer /i, '') ?? null

  const auth = async (c: Context<Vars>, next: () => Promise<void>) => {
    const found = manager.session(bearer(c))
    if (!found) return c.json({ error: 'Session expired. Sign in again.' }, 401)
    c.set('account', found.account)
    await next()
  }

  const admin = async (c: Context, next: () => Promise<void>) => {
    const given = Buffer.from(c.req.header('x-admin-token') ?? '')
    const expected = Buffer.from(config.adminToken ?? '')
    if (expected.length === 0 || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return c.json({ error: 'Admin token required.' }, 401)
    }
    await next()
  }

  // ── public

  app.get('/', (c) =>
    c.json({
      name: 'Telemetry',
      about: 'A bedside monitor for your wallet. This is the API the Android app talks to.',
      data: ATTRIBUTION.text,
      attribution: ATTRIBUTION.url,
    }),
  )

  // Wallets show this beside the app's name when they ask the user to approve a sign-in or a swap.
  const iconPath = join(import.meta.dirname, '../../assets/icon.png')
  const icon = existsSync(iconPath) ? readFileSync(iconPath) : null
  for (const path of ['/icon.png', '/favicon.ico']) {
    app.get(path, (c) => (icon ? c.body(icon, 200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' }) : c.notFound()))
  }

  app.get('/health', (c) => {
    const stream = deps.socket.status()
    return c.json({ ok: true, stream: { connected: stream.ready, lastDataAt: stream.lastDataAt }, push: deps.pushEnabled, ...manager.stats() })
  })

  app.post('/auth/siws/nonce', (c) => {
    if (!authLimit.allow(clientIp(c))) return c.json({ error: 'Too many attempts. Wait a minute.' }, 429)
    return c.json(deps.siws.issue())
  })

  app.post('/auth/siws/verify', async (c) => {
    if (!authLimit.allow(clientIp(c))) return c.json({ error: 'Too many attempts. Wait a minute.' }, 429)
    const input = await body<{ address: string; signedMessage: string; signature: string }>(c)
    if (!isAddress(input.address) || typeof input.signedMessage !== 'string' || typeof input.signature !== 'string') {
      return c.json({ error: 'Sign-in payload is incomplete.' }, 400)
    }
    const result = deps.siws.verify({ address: input.address, signedMessage: input.signedMessage, signature: input.signature })
    if (!result.ok) return c.json({ error: result.reason }, 401)

    // A slow or failing RPC should not block sign-in: the holdings screen will retry.
    const balances = await deps.rpc.holdings(result.address).catch(() => [])
    const tier = await checkTier(config.rpcUrl, result.address, balances)
    return c.json(await manager.signIn(result.address, tier, balances))
  })

  app.post('/auth/observe', async (c) => {
    if (!authLimit.allow(clientIp(c))) return c.json({ error: 'Too many attempts. Wait a minute.' }, 429)
    const { address } = await body<{ address: string }>(c)
    if (!isAddress(address)) return c.json({ error: 'That is not a Solana address.' }, 400)
    return c.json(manager.observe(address))
  })

  app.post('/session/pair', async (c) => {
    if (!authLimit.allow(clientIp(c))) return c.json({ error: 'Too many attempts. Wait a minute.' }, 429)
    const { code, pushToken } = await body<{ code: string; pushToken: string }>(c)
    if (typeof code !== 'string' || typeof pushToken !== 'string' || pushToken.length < 20) {
      return c.json({ error: 'Pairing needs the 6 digit code and this device to allow notifications.' }, 400)
    }
    return c.json(manager.pair(code, pushToken))
  })

  // ── session

  app.get('/session', auth, (c) => c.json(manager.session(bearer(c))!.session))

  app.delete('/session', auth, (c) => {
    manager.signOut(bearer(c)!)
    return c.json({ ok: true })
  })

  app.post('/session/push-token', auth, async (c) => {
    const { token } = await body<{ token: string }>(c)
    if (typeof token !== 'string' || token.length < 20) return c.json({ error: 'Missing push token.' }, 400)
    manager.setPushToken(c.get('account'), token)
    return c.json({ ok: true, pushEnabled: deps.pushEnabled })
  })

  app.post('/session/pair-code', auth, (c) => c.json(manager.pairCode(c.get('account'))))

  // ── holdings and beds

  app.get('/holdings', auth, async (c) => c.json(await manager.holdings(c.get('account'))))

  app.get('/beds', auth, (c) => c.json(manager.hello(c.get('account'))))

  app.post('/beds', auth, async (c) => {
    if (!admitLimit.allow(c.get('account'))) return c.json({ error: 'Slow down a little.' }, 429)
    const { mint } = await body<{ mint: string }>(c)
    if (!isAddress(mint)) return c.json({ error: 'That is not a token address.' }, 400)
    return c.json(await manager.admit(c.get('account'), mint))
  })

  app.delete('/beds/:id', auth, (c) => {
    manager.discharge(c.get('account'), id(c))
    return c.json({ ok: true })
  })

  app.put('/beds/:id/thresholds', auth, async (c) => {
    const patch = await body<Thresholds>(c)
    return c.json(manager.setThresholds(c.get('account'), id(c), patch))
  })

  // ── alarms

  for (const action of ['acknowledge', 'silence'] as const) {
    app.post(`/alarms/:id/${action === 'acknowledge' ? 'ack' : 'silence'}`, auth, (c) => {
      const account = c.get('account')
      const alarmId = id(c)
      if (manager.actOnFloatingDrill(account, alarmId, action)) return c.json({ ok: true })
      const alarm = action === 'acknowledge' ? manager.acknowledge(account, alarmId) : manager.silence(account, alarmId)
      // Already ended is fine: the device may be catching up after being offline.
      return c.json({ ok: true, alarm })
    })
  }

  app.get('/alarms/history', auth, (c) => c.json({ alarms: manager.history(c.get('account')) }))

  app.get('/report/burden', auth, (c) => c.json(manager.burden(c.get('account'))))

  // ── exit

  app.post('/exit/quote', auth, async (c) => {
    const account = c.get('account')
    const { session } = manager.session(bearer(c))!
    if (!session.wallet) return c.json({ error: 'Connect the wallet that holds this token to exit. Observed wallets are read-only.' }, 403)
    const { mint, percent, selfSend } = await body<{ mint: string; percent: number; selfSend: boolean }>(c)
    if (!isAddress(mint)) return c.json({ error: 'That is not a token address.' }, 400)
    const share = percent === 25 || percent === 50 ? percent : 100

    // Balances move. Read the wallet again so we never quote more than it holds.
    await manager.holdings(account).catch(() => undefined)
    const sellable = manager.sellable(account, mint)
    if (!sellable || sellable.raw <= 0n) return c.json({ error: 'This wallet no longer holds that token.' }, 404)
    const amount = (sellable.raw * BigInt(share)) / 100n
    const market = manager.marketPrice(account, mint) ?? { value: null, source: 'unavailable', at: null }
    const quote = await deps.jupiter.quote({ mint, decimals: sellable.decimals, amount, taker: session.wallet, market, selfSend: selfSend === true })
    return c.json(quote)
  })

  app.post('/exit/execute', auth, async (c) => {
    const { session } = manager.session(bearer(c))!
    if (!session.wallet) return c.json({ error: 'Connect a wallet to exit.' }, 403)
    const { mint, signedTransaction, requestId } = await body<{ mint: string; signedTransaction: string; requestId: string }>(c)
    if (!isAddress(mint) || typeof signedTransaction !== 'string' || typeof requestId !== 'string') {
      return c.json({ error: 'Exit request is incomplete.' }, 400)
    }
    const result = await deps.jupiter.execute(signedTransaction, requestId)
    if (result.status === 'Success') await manager.noteExit(c.get('account'), mint)
    return c.json(result)
  })

  /** The wallet signed and sent the swap itself (wallets without sign-only support). */
  app.post('/exit/sent', auth, async (c) => {
    const { mint } = await body<{ mint: string; signature: string }>(c)
    if (!isAddress(mint)) return c.json({ error: 'That is not a token address.' }, 400)
    await manager.noteExit(c.get('account'), mint)
    return c.json({ ok: true })
  })

  // ── drill and replay, both labelled as such everywhere they appear

  app.post('/drill', auth, async (c) => {
    const { priority, bedId } = await body<{ priority: Priority; bedId: string }>(c)
    const allowed: Priority[] = ['HIGH', 'MEDIUM', 'LOW']
    return c.json(manager.drill(c.get('account'), { priority: allowed.includes(priority as Priority) ? priority : 'HIGH', bedId, minGapMs: 5_000 }))
  })

  app.get('/replay/clips', (c) => c.json({ clips: listClips(clipsDir) }))

  app.post('/replay', auth, async (c) => {
    if (!admitLimit.allow(c.get('account'))) return c.json({ error: 'Slow down a little.' }, 429)
    const { clipId, speed } = await body<{ clipId: string; speed: number }>(c)
    const entry = listClips(clipsDir).find((e) => e.id === clipId)
    if (!entry) return c.json({ error: 'No such recording.' }, 404)
    const clip = loadClip(join(clipsDir, entry.file))
    return c.json(startReplay(manager, c.get('account'), clip, { speed: typeof speed === 'number' ? speed : 1, startAtSec: entry.startAtSec }))
  })

  // ── admin

  app.get('/admin/credits', admin, (c) =>
    c.json({ governor: deps.governor.snapshot(), stream: deps.socket.status(), recorder: deps.recorder?.status() ?? null, ...manager.stats() }),
  )

  app.post('/admin/drill', admin, async (c) => {
    const { wallet, priority } = await body<{ wallet: string; priority: Priority }>(c)
    if (!isAddress(wallet)) return c.json({ error: 'wallet is required' }, 400)
    // The wallet's own account, and any phone that is only observing it.
    const accounts = manager.accountsFor(wallet)
    if (accounts.length === 0) return c.json({ error: 'No session is watching that wallet.' }, 404)
    return c.json({ alarms: accounts.map((key) => manager.drill(key, { priority: priority ?? 'HIGH' })) })
  })

  app.post('/admin/replay', admin, async (c) => {
    const { wallet, clipId, speed, startAtSec } = await body<{ wallet: string; clipId: string; speed: number; startAtSec: number }>(c)
    const entry = listClips(clipsDir).find((e) => e.id === clipId)
    if (!isAddress(wallet) || !entry) return c.json({ error: 'wallet and a known clipId are required' }, 400)
    const clip = loadClip(join(clipsDir, entry.file))
    const account = manager.accountsFor(wallet)[0]
    if (!account) return c.json({ error: 'No session is watching that wallet.' }, 404)
    return c.json(startReplay(manager, account, clip, { speed, startAtSec: startAtSec ?? entry.startAtSec }))
  })

  return app
}
