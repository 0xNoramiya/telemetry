import { randomBytes } from 'node:crypto'
import type { AlarmLog } from '../alarms/log.js'
import { AlarmMachine, type AlarmEvent, type SavedTrack } from '../alarms/machine.js'
import type { PushSender } from '../alarms/push.js'
import { TIER_LIMITS, type TierResult } from '../auth/tier.js'
import { choosePool, listedPoolIsSound } from '../cg/pool-choice.js'
import type { CgRest, TokenSummary } from '../cg/rest.js'
import {
  ACTIONABLE_WINDOW_MS,
  ALARM_KINDS,
  ALARM_META,
  DEFAULT_THRESHOLDS,
  PULSE_MS,
  SKR_MINT,
  SOURCE,
  type Alarm,
  type AlarmKind,
  type Bed,
  type BedStatus,
  type BurdenReport,
  type Holding,
  type Position,
  type Priority,
  type ServerEvent,
  type Session,
  type StreamHealth,
  type Thresholds,
  type Tier,
  type Waveforms,
} from '../protocol.js'
import { SOL_FEE_RESERVE_LAMPORTS, toUi, type Balance, type SolanaRpc } from '../rpc/solana.js'
import type { CgSocket } from '../stream/cg-socket.js'
import type { CreditGovernor } from '../stream/governor.js'
import type { StreamHub } from '../stream/hub.js'
import type { DataMessage } from '../stream/messages.js'
import { evaluateConditions } from '../vitals/conditions.js'
import { admissionNotes, buildVitals } from '../vitals/vitals.js'
import { Monitor } from './monitor.js'

export class BedError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

interface StoredBed {
  id: string
  mint: string
  thresholds: Thresholds
  admittedAt: number
  /** Raised alarms, so a restart neither forgets an acknowledgement nor sounds the same alarm again. */
  alarms?: SavedTrack[]
}

interface Account {
  key: string
  wallet: string | null
  observing: string | null
  tier: Tier
  tierReason: string
  beds: StoredBed[]
  pushTokens: string[]
  /** Paired second devices, paged when a HIGH goes unanswered (Seeker tier). */
  rapidTokens: string[]
}

export interface ManagerState {
  accounts: Account[]
  sessions: { token: string; account: string; createdAt: number }[]
}

interface BedRuntime {
  id: string
  account: string
  mint: string
  monitor: Monitor
  thresholds: Thresholds
  machine: AlarmMachine
  admittedAt: number
  position: Position | null
  /** Last snapshot sent, to skip sending identical ones. */
  sent: string
  notes: string[]
}

export interface ManagerDeps {
  hub: StreamHub
  socket: CgSocket
  rest: CgRest
  rpc: SolanaRpc
  governor: CreditGovernor
  log: AlarmLog
  push: PushSender
  now?: () => number
  logger?: (line: string) => void
  onChange?: () => void
}

type Send = (event: ServerEvent) => void

const INFO_EVERY_MS = 10 * 60_000
const HOLDERS_EVERY_MS = 20 * 60_000
const LEAD_CHECK_AFTER_MS = 90_000
const POSITIONS_EVERY_MS = 5 * 60_000
/** How often to read a watched pool's reserve over REST when the stream reports a different pool. */
const POOL_READ_EVERY_MS = 60_000
const MAX_HOLDING_MINTS = 150

const STATUS_RANK: Record<Priority, BedStatus> = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low', TECHNICAL: 'technical' }

const mergeThresholds = (stored?: Partial<Thresholds>): Thresholds => {
  const out = structuredClone(DEFAULT_THRESHOLDS)
  for (const kind of ALARM_KINDS) if (stored?.[kind]) out[kind] = { ...out[kind], ...stored[kind] }
  return out
}

/**
 * Owns every bed: which tokens each account is watching, the shared market
 * state behind them, the alarm machine on each, and delivery of what they emit.
 */
export class BedManager {
  private readonly accounts = new Map<string, Account>()
  private readonly sessions = new Map<string, { account: string; createdAt: number }>()
  private readonly monitors = new Map<string, Monitor>()
  private readonly byPool = new Map<string, Monitor>()
  private readonly beds = new Map<string, BedRuntime>()
  private readonly listeners = new Map<string, Set<Send>>()
  private readonly balances = new Map<string, { at: number; list: Balance[] }>()
  private readonly pairCodes = new Map<string, { account: string; expires: number }>()
  private readonly admitting = new Set<string>()
  private readonly lastDrillAt = new Map<string, number>()
  private timers: NodeJS.Timeout[] = []
  private polling = false
  private readonly now: () => number
  private readonly logger: (line: string) => void

  constructor(private readonly deps: ManagerDeps) {
    this.now = deps.now ?? Date.now
    this.logger = deps.logger ?? (() => {})
    deps.hub.on('beds', (message, at) => this.onMessage(message, at))
    deps.socket.on('up', () => this.broadcastStream())
    deps.socket.on('down', () => this.broadcastStream())
  }

  // ───────────────────────────── lifecycle

  async restore(state: ManagerState | undefined) {
    if (!state) return
    for (const account of state.accounts) this.accounts.set(account.key, { ...account, rapidTokens: account.rapidTokens ?? [] })
    for (const s of state.sessions) if (this.accounts.has(s.account)) this.sessions.set(s.token, { account: s.account, createdAt: s.createdAt })
    // An observer who never admitted anything and holds no session is nobody: every "observe" tap makes a new one.
    const held = new Set([...this.sessions.values()].map((v) => v.account))
    for (const account of this.accounts.values()) {
      if (account.key.startsWith('obs:') && account.beds.length === 0 && !held.has(account.key)) this.accounts.delete(account.key)
    }

    const mints = [...new Set(state.accounts.flatMap((a) => a.beds.map((b) => b.mint)))]
    if (mints.length === 0) return
    let summaries = new Map<string, TokenSummary>()
    try {
      summaries = new Map((await this.deps.rest.tokens(mints)).data.map((t) => [t.address, t]))
    } catch (err) {
      this.logger(`restore: could not load token data (${(err as Error).message}); beds will retry on next admit`)
    }
    for (const account of this.accounts.values()) {
      for (const stored of account.beds) {
        const summary = summaries.get(stored.mint)
        if (!summary) continue
        // An existing monitor already settled its pool, so only the first bed on a token pays for the lookup.
        this.attachBed(account, stored, this.monitors.has(stored.mint) ? summary : await this.withMonitorPool(summary))
      }
    }
    this.logger(`restored ${this.beds.size} beds for ${this.accounts.size} accounts`)
  }

  state(): ManagerState {
    return {
      accounts: [...this.accounts.values()].map((account) => ({
        ...account,
        beds: account.beds.map((bed) => ({ ...bed, alarms: this.beds.get(bed.id)?.machine.snapshot() ?? bed.alarms })),
      })),
      sessions: [...this.sessions].map(([token, s]) => ({ token, ...s })),
    }
  }

  start() {
    const every = (ms: number, fn: () => void) => {
      const timer = setInterval(fn, ms)
      timer.unref?.()
      this.timers.push(timer)
    }
    every(1_000, () => this.tick())
    every(PULSE_MS, () => this.pulse())
    every(30_000, () => void this.poll())
  }

  stop() {
    for (const timer of this.timers) clearInterval(timer)
    this.timers = []
  }

  // ───────────────────────────── sessions

  private newSession(account: Account): Session {
    const token = randomBytes(32).toString('hex')
    this.sessions.set(token, { account: account.key, createdAt: this.now() })
    this.deps.onChange?.()
    return this.describe(token, account)
  }

  private describe(token: string, account: Account): Session {
    const limits = TIER_LIMITS[account.tier]
    return {
      token,
      wallet: account.wallet,
      observing: account.observing,
      tier: account.tier,
      tierReason: account.tierReason,
      bedLimit: limits.beds,
      insiderWatch: limits.insiderWatch,
    }
  }

  /** After SIWS: the wallet has proved ownership, so it gets its tier and can exit. */
  async signIn(wallet: string, tier: TierResult, balances: Balance[]): Promise<Session> {
    let account = this.accounts.get(wallet)
    if (!account) {
      account = { key: wallet, wallet, observing: null, tier: 'standard', tierReason: '', beds: [], pushTokens: [], rapidTokens: [] }
      this.accounts.set(wallet, account)
    }
    const upgraded = account.tier !== tier.tier
    account.tier = tier.tier
    account.tierReason = tier.reason
    this.balances.set(wallet, { at: this.now(), list: balances })
    if (upgraded) this.retier(account)
    const session = this.newSession(account)
    // SKR is pre-admitted for Genesis Token holders: it is the token the device is built around.
    if (tier.hasGenesisToken && !account.beds.some((b) => b.mint === SKR_MINT)) {
      await this.admit(account.key, SKR_MINT).catch((err) => this.logger(`SKR pre-admit failed: ${(err as Error).message}`))
    }
    return session
  }

  /** Read-only: watch any address without connecting a wallet. Standard tier, no exits. */
  observe(address: string): Session {
    const key = `obs:${randomBytes(8).toString('hex')}`
    const account: Account = {
      key,
      wallet: null,
      observing: address,
      tier: 'standard',
      tierReason: 'Observing a wallet (read-only)',
      beds: [],
      pushTokens: [],
      rapidTokens: [],
    }
    this.accounts.set(key, account)
    return this.newSession(account)
  }

  session(token: string | undefined | null): { session: Session; account: string } | null {
    if (!token) return null
    const found = this.sessions.get(token)
    const account = found ? this.accounts.get(found.account) : undefined
    return account ? { session: this.describe(token, account), account: account.key } : null
  }

  signOut(token: string) {
    this.sessions.delete(token)
    this.deps.onChange?.()
  }

  setPushToken(accountKey: string, pushToken: string) {
    const account = this.account(accountKey)
    // A device token belongs to one account at a time.
    for (const other of this.accounts.values()) {
      other.pushTokens = other.pushTokens.filter((t) => t !== pushToken)
      other.rapidTokens = other.rapidTokens.filter((t) => t !== pushToken)
    }
    account.pushTokens.push(pushToken)
    this.deps.onChange?.()
  }

  /** Six digits, typed into the second device to pair it for rapid response. */
  pairCode(accountKey: string): { code: string; expiresAt: number } {
    const account = this.account(accountKey)
    if (!TIER_LIMITS[account.tier].rapidResponse) throw new BedError('Rapid response is a Seeker tier feature.', 403)
    const code = String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0')
    const expiresAt = this.now() + 10 * 60_000
    this.pairCodes.set(code, { account: accountKey, expires: expiresAt })
    return { code, expiresAt }
  }

  pair(code: string, pushToken: string): { wallet: string | null } {
    const entry = this.pairCodes.get(code)
    if (!entry || entry.expires < this.now()) throw new BedError('That pairing code is wrong or has expired.', 404)
    this.pairCodes.delete(code)
    const account = this.account(entry.account)
    if (!account.rapidTokens.includes(pushToken)) account.rapidTokens.push(pushToken)
    this.deps.onChange?.()
    return { wallet: account.wallet }
  }

  /**
   * Every account watching a wallet: its owner's, and anyone observing it.
   * Observers that have an app connected come first, then the rest.
   */
  accountsFor(wallet: string): string[] {
    const keys = [...this.accounts.values()].filter((a) => a.wallet === wallet || a.observing === wallet).map((a) => a.key)
    const connected = (key: string) => (this.listeners.get(key)?.size ?? 0) > 0
    return keys.sort((a, b) => Number(connected(b)) - Number(connected(a)))
  }

  private account(key: string): Account {
    const account = this.accounts.get(key)
    if (!account) throw new BedError('Session expired. Sign in again.', 401)
    return account
  }

  private owner(account: Account) {
    return account.wallet ?? account.observing
  }

  /** Tier changed: turn insider watch on or off for every bed the account has. */
  private retier(account: Account) {
    const entitled = TIER_LIMITS[account.tier].insiderWatch
    for (const bed of this.beds.values()) {
      if (bed.account !== account.key || bed.monitor.label !== 'LIVE') continue
      bed.machine.setIdentity(this.identity(bed, account))
      bed.monitor.tradeRefs = Math.max(0, bed.monitor.tradeRefs + (entitled ? 1 : -1))
      this.syncTrades(bed.monitor)
    }
  }

  // ───────────────────────────── holdings and positions

  private async loadBalances(account: Account, maxAgeMs: number): Promise<Balance[]> {
    const owner = this.owner(account)
    if (!owner) return []
    const cached = this.balances.get(account.key)
    if (cached && this.now() - cached.at < maxAgeMs) return cached.list
    const list = await this.deps.rpc.holdings(owner)
    this.balances.set(account.key, { at: this.now(), list })
    return list
  }

  async holdings(accountKey: string): Promise<{ holdings: Holding[]; source: string; fetchedAt: number }> {
    const account = this.account(accountKey)
    const balances = await this.loadBalances(account, 15_000)
    const mints = balances.map((b) => b.mint).slice(0, MAX_HOLDING_MINTS)
    const priced = mints.length > 0 ? await this.deps.rest.tokens(mints) : { data: [], source: SOURCE.multi, fetchedAt: this.now() }
    const byMint = new Map(priced.data.map((t) => [t.address, t]))
    const monitored = new Set(account.beds.map((b) => b.mint))

    // A wallet with thousands of token accounts is mostly dust we cannot price in one page.
    const holdings: Holding[] = balances.slice(0, MAX_HOLDING_MINTS).map((b) => {
      const token = byMint.get(b.mint)
      const amount = toUi(b.raw, b.decimals)
      const price = token?.priceUsd ?? null
      return {
        mint: b.mint,
        symbol: token?.symbol ?? `${b.mint.slice(0, 4)}…`,
        name: token?.name ?? null,
        imageUrl: token?.imageUrl ?? null,
        decimals: b.decimals,
        amount,
        rawAmount: b.raw.toString(),
        priceUsd: price,
        valueUsd: price === null ? null : amount * price,
        reserveUsd: token?.totalReserveUsd ?? null,
        monitorable: Boolean(token?.topPool && price !== null),
        monitored: monitored.has(b.mint),
      }
    })
    holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1))
    this.refreshPositions(account)
    return { holdings, source: `${SOURCE.rpc} + ${SOURCE.multi}`, fetchedAt: priced.fetchedAt }
  }

  private refreshPositions(account: Account) {
    const balances = this.balances.get(account.key)?.list
    if (!balances) return
    for (const bed of this.beds.values()) {
      if (bed.account !== account.key || bed.monitor.label !== 'LIVE') continue
      const balance = balances.find((b) => b.mint === bed.mint)
      if (!balance) {
        bed.position = null
        continue
      }
      // Keep the fee reserve out of what we offer to sell when the position is SOL itself.
      const sellable = balance.native && balance.raw > SOL_FEE_RESERVE_LAMPORTS ? balance.raw - SOL_FEE_RESERVE_LAMPORTS : balance.raw
      bed.position = { amount: toUi(balance.raw, balance.decimals), rawAmount: sellable.toString(), valueUsd: null, poolSharePct: null }
    }
  }

  /** Amount the signed-in wallet can sell from this bed, in smallest units. */
  sellable(accountKey: string, mint: string): { raw: bigint; decimals: number } | null {
    const bed = this.bedFor(accountKey, mint)
    if (!bed?.position) return null
    return { raw: BigInt(bed.position.rawAmount), decimals: bed.monitor.meta.decimals }
  }

  marketPrice(accountKey: string, mint: string) {
    const bed = this.bedFor(accountKey, mint)
    const price = bed?.monitor.state.price.last()
    return price ? { value: price.v, source: bed!.monitor.sources.g1, at: price.t } : null
  }

  private bedFor(accountKey: string, mint: string) {
    for (const bed of this.beds.values()) if (bed.account === accountKey && bed.mint === mint && bed.monitor.label === 'LIVE') return bed
    return null
  }

  /** The user sold: recent alarms on this bed were acted on. */
  async noteExit(accountKey: string, mint: string) {
    const now = this.now()
    const account = this.account(accountKey)
    const bed = this.bedFor(accountKey, mint)
    if (bed) for (const alarm of bed.machine.markExit(now, ACTIONABLE_WINDOW_MS)) this.deps.log.record(accountKey, alarm, now)
    this.deps.log.markExit(accountKey, mint, now)
    this.balances.delete(accountKey)
    await this.loadBalances(account, 0).catch(() => [])
    this.refreshPositions(account)
    if (bed) this.sendBed(bed, true)
  }

  // ───────────────────────────── beds

  async admit(accountKey: string, mint: string): Promise<Bed> {
    const account = this.account(accountKey)
    const existing = this.bedFor(accountKey, mint)
    if (existing) return this.snapshot(existing)

    const limit = TIER_LIMITS[account.tier].beds
    const live = account.beds.length
    if (live >= limit) {
      throw new BedError(
        account.tier === 'seeker'
          ? `You are monitoring ${limit} tokens, the most one stream connection carries.`
          : `Standard tier monitors ${limit} tokens. Seeker Genesis Token and SKR holders get more.`,
        403,
      )
    }
    const lock = `${accountKey}|${mint}`
    if (this.admitting.has(lock)) throw new BedError('Already admitting this token.', 409)
    this.admitting.add(lock)
    try {
      const listed = (await this.deps.rest.tokens([mint])).data[0]
      if (!listed?.topPool) throw new BedError('CoinGecko has no pool for this token, so there is nothing to monitor.', 404)
      const summary = this.monitors.has(mint) ? listed : await this.withMonitorPool(listed)
      const stored: StoredBed = { id: randomBytes(6).toString('hex'), mint, thresholds: mergeThresholds(), admittedAt: this.now() }
      account.beds.push(stored)
      const bed = this.attachBed(account, stored, summary)
      this.deps.onChange?.()
      void this.loadBalances(account, 60_000)
        .then(() => {
          this.refreshPositions(account)
          this.sendBed(bed, true)
        })
        .catch(() => undefined)
      void this.pollMonitor(bed.monitor, true)
      const snapshot = this.snapshot(bed)
      this.emit(accountKey, { type: 'bed', bed: snapshot })
      return snapshot
    } finally {
      this.admitting.delete(lock)
    }
  }

  /**
   * CoinGecko's first-listed pool is the one to watch for nearly every token.
   * When it is drained, or trades some other token against ours, look through
   * the token's pools for a better one. One extra REST call, only in that case.
   */
  private async withMonitorPool(summary: TokenSummary): Promise<TokenSummary> {
    if (listedPoolIsSound(summary.address, summary)) return summary
    try {
      const choice = choosePool(summary.address, (await this.deps.rest.tokenPools(summary.address)).data)
      if (!choice || choice.address === summary.topPool?.address) return summary
      this.logger(`${summary.symbol ?? summary.address}: monitoring pool ${choice.address} (${choice.name ?? 'unnamed'}), not the listed ${summary.topPool?.address ?? 'none'}`)
      return { ...summary, monitorPool: choice }
    } catch (err) {
      this.logger(`pool choice ${summary.symbol ?? summary.address}: ${(err as Error).message}`)
      return summary
    }
  }

  private attachBed(account: Account, stored: StoredBed, summary: TokenSummary): BedRuntime {
    let monitor = this.monitors.get(stored.mint)
    if (!monitor) {
      monitor = new Monitor(
        {
          mint: summary.address,
          symbol: summary.symbol ?? `${summary.address.slice(0, 4)}…`,
          name: summary.name,
          imageUrl: summary.imageUrl,
          decimals: summary.decimals ?? 0,
        },
        summary,
      )
      this.monitors.set(stored.mint, monitor)
      const fresh = monitor
      const seed = () => {
        // The REST reading, so the bed has numbers before the first frame.
        fresh.state.applyLeadCheck(
          { priceUsd: summary.priceUsd, totalReserveUsd: summary.totalReserveUsd, topPool: summary.topPool },
          this.now(),
        )
        if (summary.monitorPool) {
          fresh.state.applyPoolReserve(summary.monitorPool.reserveUsd, this.now())
          fresh.lastPoolReadAt = this.now()
        }
        this.deps.hub.acquire('beds', 'G1', stored.mint)
        if (fresh.pool) {
          this.byPool.set(fresh.pool, fresh)
          this.deps.hub.acquire('beds', 'G5', fresh.pool)
        }
      }
      // A pool we chose ourselves can price the token a little apart from the stream, whose price follows the
      // listed pool. Joining the two would draw a step that never happened, so that trace starts from live data.
      if (monitor.pool && !monitor.ownPool) {
        // History first, then live: the price series only accepts samples in time order.
        void this.deps.rest
          .minuteCloses(monitor.pool, stored.mint)
          .then(({ data }) => fresh.state.backfillPrice(data))
          .catch((err: Error) => this.logger(`price history ${fresh.meta.symbol}: ${err.message}`))
          .finally(seed)
      } else {
        seed()
      }
    }
    monitor.refs += 1
    if (TIER_LIMITS[account.tier].insiderWatch) monitor.tradeRefs += 1
    this.syncTrades(monitor)

    const bed: BedRuntime = {
      id: stored.id,
      account: account.key,
      mint: stored.mint,
      monitor,
      thresholds: mergeThresholds(stored.thresholds),
      machine: new AlarmMachine({ bedId: stored.id, mint: stored.mint, symbol: monitor.meta.symbol, label: 'LIVE', recordedAt: null, rapidResponse: false }),
      admittedAt: stored.admittedAt,
      position: null,
      sent: '',
      notes: [],
    }
    bed.machine.setIdentity(this.identity(bed, account))
    if (stored.alarms) bed.machine.restore(stored.alarms)
    this.beds.set(bed.id, bed)
    return bed
  }

  private identity(bed: BedRuntime, account: Account) {
    return {
      bedId: bed.id,
      mint: bed.mint,
      symbol: bed.monitor.meta.symbol,
      label: bed.monitor.label,
      recordedAt: null,
      rapidResponse: TIER_LIMITS[account.tier].rapidResponse && account.rapidTokens.length > 0,
    }
  }

  /** G2 costs up to 10 messages a second on a busy pool. Only stream it when someone is entitled and there is budget. */
  private syncTrades(monitor: Monitor) {
    if (monitor.label !== 'LIVE' || !monitor.pool) return
    const want = monitor.tradeRefs > 0 && this.deps.governor.allowTrades()
    if (want && !monitor.tradesOn) monitor.tradesOn = this.deps.hub.acquire('beds', 'G2', monitor.pool)
    else if (!want && monitor.tradesOn) {
      this.deps.hub.release('beds', 'G2', monitor.pool)
      monitor.tradesOn = false
    }
  }

  discharge(accountKey: string, bedId: string) {
    const account = this.account(accountKey)
    const bed = this.beds.get(bedId)
    if (!bed || bed.account !== accountKey) throw new BedError('No such bed.', 404)
    const now = this.now()
    this.deliver(bed, bed.machine.endAll(now), now)
    this.beds.delete(bedId)
    account.beds = account.beds.filter((b) => b.id !== bedId)

    const monitor = bed.monitor
    if (monitor.label === 'LIVE') {
      monitor.refs -= 1
      if (TIER_LIMITS[account.tier].insiderWatch) monitor.tradeRefs = Math.max(0, monitor.tradeRefs - 1)
      this.syncTrades(monitor)
      if (monitor.refs <= 0) {
        this.deps.hub.release('beds', 'G1', monitor.meta.mint)
        if (monitor.pool) {
          this.deps.hub.release('beds', 'G5', monitor.pool)
          this.byPool.delete(monitor.pool)
        }
        this.monitors.delete(monitor.meta.mint)
      }
    } else {
      monitor.finished = true
      this.replays.get(bedId)?.()
      this.replays.delete(bedId)
    }
    this.emit(accountKey, { type: 'bed_removed', bedId })
    this.deps.onChange?.()
  }

  setThresholds(accountKey: string, bedId: string, patch: Partial<Thresholds>): Bed {
    const account = this.account(accountKey)
    const bed = this.beds.get(bedId)
    if (!bed || bed.account !== accountKey) throw new BedError('No such bed.', 404)
    for (const kind of ALARM_KINDS) {
      const next = patch[kind]
      if (!next) continue
      const meta = ALARM_META[kind]
      const level = Number(next.level)
      const delaySec = Number(next.delaySec)
      if (!Number.isFinite(level) || level < meta.min || level > meta.max) {
        throw new BedError(`${meta.title}: level must be between ${meta.min} and ${meta.max}${meta.unit}.`)
      }
      if (!Number.isFinite(delaySec) || delaySec < 0 || delaySec > 600) throw new BedError(`${meta.title}: delay must be 0 to 600 seconds.`)
      bed.thresholds[kind] = { enabled: Boolean(next.enabled), level, delaySec }
    }
    const stored = account.beds.find((b) => b.id === bedId)
    if (stored) stored.thresholds = structuredClone(bed.thresholds)
    this.deps.onChange?.()
    return this.sendBed(bed, true)
  }

  // ───────────────────────────── alarms

  acknowledge(accountKey: string, alarmId: string): Alarm | null {
    return this.act(accountKey, alarmId, (bed, now) => {
      const alarm = bed.machine.find(alarmId)
      const events = bed.machine.acknowledge(alarmId, now)
      // Accepting a security change makes the new state the baseline, so it does not re-alarm forever.
      if (alarm?.kind === 'security_change') bed.monitor.state.rebaselineSecurity()
      return events
    })
  }

  silence(accountKey: string, alarmId: string): Alarm | null {
    return this.act(accountKey, alarmId, (bed, now) => bed.machine.silence(alarmId, now))
  }

  private act(accountKey: string, alarmId: string, fn: (bed: BedRuntime, now: number) => AlarmEvent[]): Alarm | null {
    this.account(accountKey)
    for (const bed of this.beds.values()) {
      if (bed.account !== accountKey) continue
      const alarm = bed.machine.find(alarmId)
      if (!alarm) continue
      const now = this.now()
      this.deliver(bed, fn(bed, now), now)
      this.sendBed(bed, true)
      return alarm
    }
    return null
  }

  history(accountKey: string) {
    this.account(accountKey)
    return this.deps.log.history(accountKey)
  }

  burden(accountKey: string): BurdenReport {
    this.account(accountKey)
    const thresholds = new Map<string, Thresholds>()
    for (const bed of this.beds.values()) if (bed.account === accountKey) thresholds.set(bed.id, bed.thresholds)
    return this.deps.log.burden(accountKey, this.now(), thresholds)
  }

  /**
   * A mock code: a synthetic HIGH alarm, labelled DRILL, to prove the device
   * will wake up. Hospitals run them for the same reason.
   */
  drill(accountKey: string, opts: { priority?: Priority; bedId?: string; minGapMs?: number } = {}): Alarm {
    const account = this.account(accountKey)
    const now = this.now()
    const last = this.lastDrillAt.get(accountKey) ?? 0
    if (opts.minGapMs && now - last < opts.minGapMs) throw new BedError('One drill at a time. Try again in a few seconds.', 429)
    this.lastDrillAt.set(accountKey, now)

    const priority = opts.priority ?? 'HIGH'
    const kind: AlarmKind = priority === 'HIGH' ? 'liquidity_arrest' : priority === 'MEDIUM' ? 'haemorrhage' : priority === 'LOW' ? 'drift' : 'leads_off'
    const bed = [...this.beds.values()].find((b) => b.account === accountKey && (!opts.bedId || b.id === opts.bedId))
    const alarm: Alarm = {
      id: `drill:${now.toString(36)}${randomBytes(3).toString('hex')}`,
      bedId: bed?.id ?? 'drill',
      mint: bed?.mint ?? '',
      symbol: bed?.monitor.meta.symbol ?? 'DRILL',
      kind,
      priority,
      soundAs: priority,
      label: 'DRILL',
      phase: 'active',
      title: ALARM_META[kind].title,
      explanation: 'This is a drill. Nothing happened to your tokens. It checks that alarms reach this device.',
      evidence: [{ label: 'Source', value: 'Synthetic drill', source: SOURCE.drill, at: now }],
      raisedAt: now,
      conditionClearedAt: null,
      acknowledgedAt: null,
      silencedUntil: null,
      escalatedAt: null,
      endedAt: null,
      exitedAt: null,
      recordedAt: null,
    }
    if (bed) {
      this.deliver(bed, bed.machine.inject(alarm), now)
      this.sendBed(bed, true)
    } else {
      // No bed to hang it on: deliver once, and let acknowledge end it on the device.
      this.fanOut(account, alarm, 'raised', now)
      this.floatingDrills.set(alarm.id, { account: accountKey, alarm })
    }
    return alarm
  }

  private readonly floatingDrills = new Map<string, { account: string; alarm: Alarm }>()

  /** Acknowledge or silence a drill that has no bed. Returns true when it handled the id. */
  actOnFloatingDrill(accountKey: string, alarmId: string, action: 'acknowledge' | 'silence'): boolean {
    const entry = this.floatingDrills.get(alarmId)
    if (!entry || entry.account !== accountKey) return false
    const now = this.now()
    const account = this.account(accountKey)
    if (action === 'silence') {
      this.fanOut(account, entry.alarm, 'silenced', now)
      return true
    }
    entry.alarm.acknowledgedAt = now
    entry.alarm.phase = 'ended'
    entry.alarm.endedAt = now
    this.floatingDrills.delete(alarmId)
    this.fanOut(account, entry.alarm, 'ended', now)
    return true
  }

  // ───────────────────────────── replay

  private readonly replays = new Map<string, () => void>()

  /**
   * Admit a bed fed from a recording instead of the live stream. The caller
   * drives it through the returned handle; the bed is labelled REPLAY and
   * every alarm it raises carries the time the event was really recorded.
   */
  admitReplay(
    accountKey: string,
    meta: { summary: TokenSummary; recordedAtOf: (t: number) => number; speed: number; onDischarge: () => void },
  ): { bedId: string; monitor: Monitor; finish: () => void } {
    this.account(accountKey)
    const s = meta.summary
    const monitor = new Monitor(
      { mint: s.address, symbol: s.symbol ?? `${s.address.slice(0, 4)}…`, name: s.name, imageUrl: s.imageUrl, decimals: s.decimals ?? 0 },
      s,
      'REPLAY',
      meta.recordedAtOf,
      meta.speed,
    )
    monitor.refs = 1
    const id = `replay-${randomBytes(5).toString('hex')}`
    const now = this.now()
    const bed: BedRuntime = {
      id,
      account: accountKey,
      mint: s.address,
      monitor,
      thresholds: mergeThresholds(),
      machine: new AlarmMachine({ bedId: id, mint: s.address, symbol: monitor.meta.symbol, label: 'REPLAY', recordedAt: meta.recordedAtOf(now), rapidResponse: false }),
      admittedAt: now,
      position: null,
      sent: '',
      notes: [],
    }
    // A recording has no socket to lose.
    bed.thresholds.leads_off.enabled = false
    this.beds.set(id, bed)
    this.replays.set(id, meta.onDischarge)
    // Not added to account.beds: a replay is not persisted and does not use up a bed.
    this.emit(accountKey, { type: 'bed', bed: this.snapshot(bed) })
    return {
      bedId: id,
      monitor,
      finish: () => {
        monitor.finished = true
        bed.notes = ['Replay finished. The recording has no more data.']
        this.sendBed(bed, true)
      },
    }
  }

  // ───────────────────────────── stream in

  private onMessage(message: DataMessage, at: number) {
    switch (message.c) {
      case 'G1':
        this.monitors.get(message.ta)?.state.applyPrice(message, at)
        return
      case 'G5':
        this.byPool.get(message.pa)?.state.applyPoolStats(message, at)
        return
      case 'G2':
        this.byPool.get(message.pa)?.state.applyTrade(message, at)
        return
      case 'G4':
        return
    }
  }

  // ───────────────────────────── loops

  private tick() {
    const now = this.now()
    const socketDownSince = this.deps.socket.status().downSince
    for (const bed of this.beds.values()) {
      const monitor = bed.monitor
      if (monitor.finished) continue
      const price = monitor.state.price.last()?.v ?? null
      const top = monitor.state.reserveTop.last()?.v ?? null
      if (bed.position) {
        bed.position.valueUsd = price === null ? null : bed.position.amount * price
        bed.position.poolSharePct = bed.position.valueUsd !== null && top ? (bed.position.valueUsd / top) * 100 : null
      }
      const evals = evaluateConditions(
        monitor.state,
        bed.thresholds,
        {
          positionUsd: bed.position?.valueUsd ?? null,
          socketDownSince: monitor.label === 'LIVE' ? socketDownSince : null,
          sources: monitor.sources,
        },
        now,
      )
      const before = { ...bed.machine.filteredByDelay }
      const events = bed.machine.step(evals, bed.thresholds, now)
      for (const kind of ALARM_KINDS) {
        if ((bed.machine.filteredByDelay[kind] ?? 0) > (before[kind] ?? 0)) {
          this.deps.log.recordFiltered(bed.account, { bedId: bed.id, mint: bed.mint, symbol: monitor.meta.symbol, kind }, now)
        }
      }
      if (events.length > 0) {
        this.deliver(bed, events, now)
        this.sendBed(bed, true)
      }
    }
  }

  private pulse() {
    const now = this.now()
    const stream = this.streamHealth()
    for (const [accountKey, sends] of this.listeners) {
      if (sends.size === 0) continue
      const points: Record<string, { price: number | null; reserve: number | null; flow: number | null }> = {}
      for (const bed of this.beds.values()) {
        if (bed.account !== accountKey) continue
        points[bed.id] = bed.monitor.pulse()
        this.sendBed(bed, false)
      }
      this.emit(accountKey, { type: 'pulse', at: Math.floor(now / PULSE_MS) * PULSE_MS, points })
      // Without this the app only hears about the stream when it drops, and "last data" never moves.
      this.emit(accountKey, { type: 'stream', stream })
    }
  }

  /** REST upkeep: security and holders on a slow cycle, and a lead check for quiet tokens. */
  private async poll() {
    if (this.polling) return
    this.polling = true
    try {
      const now = this.now()
      for (const monitor of this.monitors.values()) {
        this.syncTrades(monitor)
        await this.pollMonitor(monitor, false)
      }

      // A token nobody trades sends no frames. Ask REST before calling the lead off.
      const quiet = [...this.monitors.values()].filter(
        (m) => now - (m.state.lastDataAt ?? 0) > LEAD_CHECK_AFTER_MS && now - m.lastLeadCheckAt > LEAD_CHECK_AFTER_MS,
      )
      if (quiet.length > 0) {
        for (const m of quiet) m.lastLeadCheckAt = now
        try {
          const { data, fetchedAt } = await this.deps.rest.tokens(quiet.map((m) => m.meta.mint))
          for (const token of data) {
            this.monitors.get(token.address)?.state.applyLeadCheck(
              { priceUsd: token.priceUsd, totalReserveUsd: token.totalReserveUsd, topPool: token.topPool },
              fetchedAt,
            )
          }
        } catch (err) {
          this.logger(`lead check failed: ${(err as Error).message}`)
        }
      }

      // The stream carries the reserve of one pool per token, its own pick. When ours is another, or is one
      // we chose and the stream has gone quiet on it, read the reserve here instead.
      const offList = [...this.monitors.values()].filter(
        (m) =>
          m.label === 'LIVE' &&
          m.pool &&
          (m.ownPool || !m.state.watchesListedPool) &&
          now - (m.state.reserveTop.last()?.t ?? 0) > POOL_READ_EVERY_MS &&
          now - m.lastPoolReadAt > POOL_READ_EVERY_MS,
      )
      if (offList.length > 0) {
        for (const m of offList) m.lastPoolReadAt = now
        try {
          const { data, fetchedAt } = await this.deps.rest.pools(offList.map((m) => m.pool!))
          const reserves = new Map(data.map((pool) => [pool.address, pool.reserveUsd]))
          for (const m of offList) m.state.applyPoolReserve(reserves.get(m.pool!) ?? null, fetchedAt)
        } catch (err) {
          this.logger(`pool read failed: ${(err as Error).message}`)
        }
      }

      for (const account of this.accounts.values()) {
        if (account.beds.length === 0 || !this.owner(account)) continue
        const cached = this.balances.get(account.key)
        if (cached && now - cached.at < POSITIONS_EVERY_MS) continue
        await this.loadBalances(account, 0)
          .then(() => this.refreshPositions(account))
          .catch(() => undefined)
      }
    } finally {
      this.polling = false
    }
  }

  private async pollMonitor(monitor: Monitor, force: boolean) {
    const now = this.now()
    const mint = monitor.meta.mint
    if (force || now - monitor.lastInfoAt > INFO_EVERY_MS) {
      monitor.lastInfoAt = now
      try {
        const info = await this.deps.rest.tokenInfo(mint)
        const first = monitor.state.securityBaseline === null
        monitor.state.applyInfo(info.data, info.fetchedAt)
        if (first) {
          const notes = admissionNotes(monitor.state.securityBaseline)
          for (const bed of this.beds.values()) if (bed.monitor === monitor) bed.notes = notes
        }
      } catch (err) {
        this.logger(`token info ${monitor.meta.symbol}: ${(err as Error).message}`)
      }
    }
    // Holders feed the insider set, so only pay for them when someone is watching insiders.
    if (monitor.tradeRefs > 0 && (force || now - monitor.lastHoldersAt > HOLDERS_EVERY_MS)) {
      monitor.lastHoldersAt = now
      try {
        const holders = await this.deps.rest.topHolders(mint)
        monitor.state.applyHolders(holders.data, holders.fetchedAt)
      } catch (err) {
        this.logger(`top holders ${monitor.meta.symbol}: ${(err as Error).message}`)
      }
    }
  }

  // ───────────────────────────── out

  /** Subscribe a connected app to its account's events. Returns the unsubscribe. */
  attach(accountKey: string, send: Send): () => void {
    let set = this.listeners.get(accountKey)
    if (!set) this.listeners.set(accountKey, (set = new Set()))
    set.add(send)
    send(this.hello(accountKey))
    return () => set.delete(send)
  }

  hello(accountKey: string): Extract<ServerEvent, { type: 'hello' }> {
    const now = this.now()
    const beds: Bed[] = []
    const waveforms: Record<string, Waveforms> = {}
    for (const bed of this.beds.values()) {
      if (bed.account !== accountKey) continue
      beds.push(this.snapshot(bed))
      waveforms[bed.id] = bed.monitor.waveforms(now)
    }
    beds.sort((a, b) => a.admittedAt - b.admittedAt)
    return { type: 'hello', beds, waveforms, stream: this.streamHealth(), serverTime: now }
  }

  streamHealth(): StreamHealth {
    const s = this.deps.socket.status()
    return { connected: s.ready, lastDataAt: s.lastDataAt, downSince: s.downSince }
  }

  private broadcastStream() {
    const event: ServerEvent = { type: 'stream', stream: this.streamHealth() }
    for (const key of this.listeners.keys()) this.emit(key, event)
  }

  private emit(accountKey: string, event: ServerEvent) {
    for (const send of this.listeners.get(accountKey) ?? []) {
      try {
        send(event)
      } catch {
        // A dead socket is cleaned up by its own close handler.
      }
    }
  }

  private snapshot(bed: BedRuntime): Bed {
    const now = this.now()
    const monitor = bed.monitor
    const account = this.accounts.get(bed.account)
    const insiderWatch = monitor.label === 'REPLAY' ? monitor.state.insiders.size > 0 : monitor.tradesOn && Boolean(account && TIER_LIMITS[account.tier].insiderWatch)
    const alarms = bed.machine.current()
    const worst = alarms.find((a) => a.phase === 'active' || a.phase === 'latched')
    const status: BedStatus = worst ? STATUS_RANK[worst.soundAs] : monitor.state.price.length === 0 ? 'warming' : 'stable'
    const notes = [...bed.notes]
    if (monitor.label === 'REPLAY' && monitor.speed !== 1) notes.unshift(`Replayed at ${monitor.speed}x speed. Alarm windows are compressed by the same factor.`)
    return {
      id: bed.id,
      mint: bed.mint,
      symbol: monitor.meta.symbol,
      name: monitor.meta.name,
      imageUrl: monitor.meta.imageUrl,
      decimals: monitor.meta.decimals,
      pool: monitor.pool,
      label: monitor.label,
      recordedAt: monitor.recordedAtOf ? monitor.recordedAtOf(now) : null,
      admittedAt: bed.admittedAt,
      status,
      vitals: buildVitals(monitor.state, now, { insiderWatch, sources: monitor.sources }),
      position: bed.position,
      thresholds: bed.thresholds,
      alarms,
      admissionNotes: notes,
    }
  }

  private sendBed(bed: BedRuntime, force: boolean): Bed {
    const snapshot = this.snapshot(bed)
    const serialised = JSON.stringify(snapshot)
    if (force || serialised !== bed.sent) {
      bed.sent = serialised
      this.emit(bed.account, { type: 'bed', bed: snapshot })
    }
    return snapshot
  }

  private deliver(bed: BedRuntime, events: AlarmEvent[], now: number) {
    const account = this.accounts.get(bed.account)
    if (!account) return
    for (const { event, alarm } of events) {
      // A replayed alarm carries the moment it really happened.
      if (bed.monitor.recordedAtOf && event === 'raised') alarm.recordedAt = bed.monitor.recordedAtOf(alarm.raisedAt)
      this.deps.log.record(bed.account, alarm, now)
      if (event === 'raised' || event === 'escalated') {
        this.logger(`${alarm.label} ${alarm.soundAs} ${alarm.title} on ${alarm.symbol}: ${alarm.explanation}`)
      }
      this.fanOut(account, alarm, event, now)
    }
    if (events.length > 0) this.deps.onChange?.()
  }

  private fanOut(account: Account, alarm: Alarm, event: AlarmEvent['event'], now: number) {
    this.emit(account.key, { type: 'alarm', alarm: structuredClone(alarm), event })
    if (!this.deps.push.enabled) return
    // Quiet housekeeping events go to every device so they all stop sounding.
    const targets = event === 'rapid_response' ? account.rapidTokens : event === 'raised' || event === 'escalated' || event === 'reminder' ? account.pushTokens : [...account.pushTokens, ...account.rapidTokens]
    if (targets.length === 0) return
    void this.deps.push
      .send(targets, alarm, event)
      .then(({ dead }) => {
        if (dead.length === 0) return
        account.pushTokens = account.pushTokens.filter((t) => !dead.includes(t))
        account.rapidTokens = account.rapidTokens.filter((t) => !dead.includes(t))
        this.deps.onChange?.()
      })
      .catch((err: Error) => this.logger(`push failed at ${now}: ${err.message}`))
  }

  // ───────────────────────────── introspection

  stats() {
    return {
      accounts: this.accounts.size,
      sessions: this.sessions.size,
      beds: this.beds.size,
      monitors: this.monitors.size,
      insiderWatch: [...this.monitors.values()].filter((m) => m.tradesOn).length,
      connectedApps: [...this.listeners.values()].reduce((n, s) => n + s.size, 0),
    }
  }
}
