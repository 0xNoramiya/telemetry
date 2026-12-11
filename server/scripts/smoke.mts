// End-to-end smoke test against a running server: observe a wallet, admit beds,
// read the live socket, run a drill, acknowledge it.
//   node --import tsx scripts/smoke.mts [wallet]
import WebSocket from 'ws'

const base = process.env.BASE ?? 'http://localhost:8787'
const wallet = process.argv[2] ?? '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json()
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`)
  return json
}

const session = await call('POST', '/auth/observe', undefined, { address: wallet })
console.log('session', { tier: session.tier, bedLimit: session.bedLimit, observing: session.observing })

const { holdings } = await call('GET', '/holdings', session.token)
console.log(`holdings: ${holdings.length}`)
for (const h of holdings.slice(0, 6)) console.log(`  ${h.symbol.padEnd(10)} $${Math.round(h.valueUsd ?? 0).toLocaleString()} monitorable=${h.monitorable}`)

const targets = holdings.filter((h: any) => h.monitorable).slice(0, 3)
for (const h of targets) {
  const bed = await call('POST', '/beds', session.token, { mint: h.mint })
  console.log(`admitted ${bed.symbol} bed=${bed.id} pool=${bed.pool?.slice(0, 6)} status=${bed.status}`)
}

const counts: Record<string, number> = {}
const ws = new WebSocket(`${base.replace('http', 'ws')}/beds/stream?token=${session.token}`)
let drillId: string | null = null
ws.on('message', (raw) => {
  const event = JSON.parse(String(raw))
  counts[event.type] = (counts[event.type] ?? 0) + 1
  if (event.type === 'hello') {
    for (const bed of event.beds) {
      const v = bed.vitals
      console.log(`  hello ${bed.symbol}: price ${v.price.value} liq ${Math.round(v.reserveTotal.value ?? 0)} top10 ${v.top10Pct.value} position ${JSON.stringify(bed.position)} notes ${JSON.stringify(bed.admissionNotes)}`)
      const w = event.waveforms[bed.id]
      console.log(`    waveform points with data: ${w.price.filter((p: unknown) => p !== null).length}/${w.price.length}`)
    }
  }
  if (event.type === 'alarm') console.log(`  alarm ${event.event}: [${event.alarm.label}] ${event.alarm.soundAs} ${event.alarm.title} phase=${event.alarm.phase}`)
})
await new Promise((r) => setTimeout(r, 12_000))
const drill = await call('POST', '/drill', session.token, { priority: 'HIGH' })
drillId = drill.id
await new Promise((r) => setTimeout(r, 2_000))
await call('POST', `/alarms/${encodeURIComponent(drillId!)}/silence`, session.token)
await new Promise((r) => setTimeout(r, 1_000))
await call('POST', `/alarms/${encodeURIComponent(drillId!)}/ack`, session.token)
await new Promise((r) => setTimeout(r, 6_000))
const hello = await call('GET', '/beds', session.token)
for (const bed of hello.beds) {
  const v = bed.vitals
  console.log(`  later ${bed.symbol}: status ${bed.status} price ${v.price.value} (${v.price.source}) flow5m ${JSON.stringify(v.flow5m.value)} sec ${JSON.stringify(v.security.value)}`)
}
console.log('burden', JSON.stringify((await call('GET', '/report/burden', session.token)).totals))
console.log('events', counts)
for (const bed of hello.beds) await call('DELETE', `/beds/${bed.id}`, session.token)
ws.close()
process.exit(0)
