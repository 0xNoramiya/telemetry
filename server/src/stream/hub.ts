import type { CgSocket } from './cg-socket.js'
import type { Consumer, CreditGovernor } from './governor.js'
import { subscriptionKey, type DataMessage } from './messages.js'

type AddressChannel = 'G1' | 'G2' | 'G5'
type Listener = (message: DataMessage, receivedAt: number) => void

/**
 * Shares one socket between the bed monitor and the sentinel recorder.
 *
 * Subscriptions are reference counted per consumer, every billable message is
 * attributed to whoever asked for it, and each consumer only hears its own.
 */
export class StreamHub {
  private readonly owners = new Map<string, Set<Consumer>>()
  private readonly listeners = new Map<Consumer, Set<Listener>>()
  private newTokenOwner: Consumer | null = null

  constructor(
    private readonly socket: CgSocket,
    private readonly governor: CreditGovernor,
    private readonly network = 'solana',
    private readonly now: () => number = Date.now,
  ) {
    socket.on('message', (message) => this.route(message))
  }

  acquire(consumer: Consumer, channel: AddressChannel, address: string): boolean {
    const id = `${channel}|${this.network}:${address}`
    const owners = this.owners.get(id)
    if (owners) {
      owners.add(consumer)
      return true
    }
    if (!this.socket.want(channel, this.network, address)) return false
    this.owners.set(id, new Set([consumer]))
    return true
  }

  release(consumer: Consumer, channel: AddressChannel, address: string) {
    const id = `${channel}|${this.network}:${address}`
    const owners = this.owners.get(id)
    if (!owners?.delete(consumer)) return
    if (owners.size === 0) {
      this.owners.delete(id)
      this.socket.unwant(channel, this.network, address)
    }
  }

  holds(consumer: Consumer, channel: AddressChannel, address: string) {
    return this.owners.get(`${channel}|${this.network}:${address}`)?.has(consumer) ?? false
  }

  watchNewTokens(consumer: Consumer, events: ('launchpad_new' | 'launchpad_graduated' | 'dex_new')[] | null) {
    this.newTokenOwner = events ? consumer : null
    this.socket.setNewTokenFilter(events ? { networks: [this.network], events } : null)
  }

  on(consumer: Consumer, listener: Listener) {
    let set = this.listeners.get(consumer)
    if (!set) this.listeners.set(consumer, (set = new Set()))
    set.add(listener)
    return () => set.delete(listener)
  }

  private route(message: DataMessage) {
    const receivedAt = this.now()
    const key = subscriptionKey(message)
    const owners: Iterable<Consumer> =
      message.c === 'G4'
        ? this.newTokenOwner
          ? [this.newTokenOwner]
          : []
        : (this.owners.get(`${message.c}|${key}`) ?? [])

    const list = [...owners]
    for (const consumer of list) {
      for (const listener of this.listeners.get(consumer) ?? []) listener(message, receivedAt)
    }
    // One message, one charge. Beds take the bill when both are listening, and
    // late frames after an unsubscribe are still billed by CoinGecko, so count those too.
    this.governor.recordMessage(message.c, key, list.includes('beds') || list.length === 0 ? 'beds' : 'recorder')
  }
}
