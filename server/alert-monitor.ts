import { setTimeout as wait } from 'node:timers/promises'
import { createServer } from 'node:http'
import { generateRequestDetails } from 'web-push'
import { assets, usdc, type Ticker } from '../src/market/assets.ts'
import { validUntil } from '../src/market/market.ts'
import { maxRemoteSales, type AlertRule } from '../src/shared/alert.ts'
import { getOrder } from '../src/trading/orders.ts'
import { usdValue } from '../src/trading/units.ts'
import { isSubscription } from './alert-api.ts'
import { heliusPrices } from './market/helius.ts'
import type { alertStore, AlertCandidate, Delivery, Observation } from './alert-store.ts'

type Store = Pick<ReturnType<typeof alertStore>, 'due' | 'record' | 'delivered'>
type Result = Parameters<Store['delivered']>[1]
const key = (r: AlertRule) => r.s + ':' + (r.amount ?? '')

// Read the pools at the newest slot. A failed read leaves every rule armed.
async function marks(heliusKey: string) {
  const observedAt = Date.now()
  const deadline = validUntil({ tickTime: observedAt })
  const prices = await heliusPrices(heliusKey)
  return new Map<Ticker, Observation>(
    [...prices].map(([symbol, value]) => [symbol, { observedAt, validUntil: deadline, value }]),
  )
}

// A reference price can never stand in for a quote. Reuse the browser's
// mint, amount, output and expiry validation without supplying a wallet.
async function sale(rule: AlertRule, mark: Observation) {
  const { s: symbol, amount } = rule
  if (!amount || Date.now() >= mark.validUntil) return
  const { mint, decimals } = assets[symbol]
  const quote = await getOrder({
    symbol,
    amount,
    buy: false,
    inputMint: mint,
    outputMint: usdc,
    mark: mark.value,
    dollars: usdValue(amount, mark.value, decimals),
  })
  return {
    observedAt: quote.requested,
    validUntil: Math.min(mark.validUntil, quote.expires),
    value: quote.value,
  }
}

// Revalidate at the network boundary. Do not follow redirects or include
// balances, quantities, prices, device tokens or user-provided links.
export async function deliver({ subscription, message }: Delivery): Promise<Result> {
  if (!isSubscription(subscription)) return 'gone'
  const { id, at } = message
  const ttl = Math.min(120, Math.floor((at + 300000 - Date.now()) / 1000))
  if (ttl <= 0) return 'failed'
  let request
  try {
    const payload = JSON.stringify(
      'count' in message
        ? { id, at, count: message.count }
        : { id, at, s: message.s, sale: message.sale },
    )
    request = generateRequestDetails(subscription, payload, {
      TTL: ttl,
      topic: id.replaceAll('-', ''),
      urgency: 'high',
    })
  } catch {
    return 'failed'
  }
  try {
    const response = await fetch(subscription.endpoint, {
      method: 'POST',
      headers: request.headers,
      body: new Uint8Array(request.body),
      signal: AbortSignal.timeout(4000),
      redirect: 'manual',
    })
    void response.body?.cancel().catch(() => {})
    const status = response.status
    if (response.ok) return 'sent'
    if (status === 404 || status === 410) return 'gone'
    return status === 408 || status === 429 || status >= 500 ? 'retry' : 'failed'
  } catch {
    return 'retry'
  }
}

// Keep a whole device together for one atomic check. The store orders by next
// check time so a busy first group moves behind untouched devices next run.
function batch(queue: AlertCandidate[]) {
  const group: AlertCandidate[] = []
  const sizes = new Map<string, AlertRule>()
  for (const candidate of queue) {
    const additions = candidate.rules.filter((r) => r.amount && !sizes.has(key(r)))
    if (sizes.size + new Set(additions.map(key)).size > maxRemoteSales) break
    for (const rule of additions) sizes.set(key(rule), rule)
    group.push(candidate)
  }
  queue.splice(0, group.length)
  return { group, sizes }
}

async function sample(
  { group, sizes }: ReturnType<typeof batch>,
  heliusKey: string,
  pace: () => Promise<void>,
) {
  const rules = group.flatMap((device) => device.rules)
  const values = new Map<string, Observation>()
  if (!rules.length) return values
  const prices = await marks(heliusKey).catch(() => undefined)
  if (!prices) return values
  for (const rule of rules) {
    const price = prices.get(rule.s)
    if (!rule.amount && price) values.set(key(rule), price)
  }
  for (const [name, rule] of sizes) {
    const price = prices.get(rule.s)
    if (!price) continue
    await pace()
    const estimate = await sale(rule, price).catch(() => undefined)
    if (estimate) values.set(name, estimate)
  }
  return values
}

export function alertMonitor(
  store: Store,
  heliusKey: string,
  pause: (ms: number) => Promise<void> = wait,
) {
  let nextRequest = 0
  // Quotes use Jupiter's keyless budget. Never burst after a slow call.
  async function pace() {
    const delay = nextRequest - Date.now()
    if (delay > 0) await pause(delay)
    nextRequest = Date.now() + 2100
  }
  return async () => {
    const start = Date.now()
    const queue = (await store.due(12)).slice(0, 12)
    const deliveries: Delivery[] = []
    let storageError = false
    const totals = { checked: 0, unavailable: 0, deferred: 0, sent: 0, retry: 0, gone: 0, failed: 0 }
    for (let i = 0; i < 3 && queue.length && Date.now() < start + 30000; i++) {
      const current = batch(queue)
      const refs = await sample(current, heliusKey, pace)
      await Promise.all(
        current.group.map(async (device) => {
          const observations = new Map<string, Observation>()
          const now = Date.now()
          for (const rule of device.rules) {
            const ref = refs.get(key(rule))
            if (ref && ref.observedAt <= now && ref.validUntil > now) observations.set(rule.id, ref)
            else totals.unavailable++
          }
          try {
            deliveries.push(...(await store.record(device, observations)))
            totals.checked++
          } catch {
            storageError = true
          }
        }),
      )
      // Flush before pricing the next group. Unacknowledged deliveries can be
      // retried after a crash with the same topic and event ID.
      while (deliveries.length && Date.now() < start + 49000) {
        await Promise.all(
          deliveries.splice(0, 6).map(async (item) => {
            const result = await deliver(item)
            try {
              await store.delivered(item, result)
              totals[result]++
            } catch {
              storageError = true
            }
          }),
        )
      }
    }
    totals.deferred = queue.length
    if (storageError) throw Error('Alert storage unavailable')
    return { ...totals, pending: deliveries.length }
  }
}

// Only the private Cloud Run service handles this route. Invoker IAM authenticates
// the scheduler before requests reach the container. No request data selects work.
export function monitorServer(tick: () => Promise<unknown>) {
  let running = false
  let next = 0
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.url !== '/tick' || req.method !== 'POST') return void res.writeHead(404).end()
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0)
      return void res.writeHead(400).end()
    if (running || Date.now() < next) return void res.writeHead(429).end()
    next = Date.now() + 45000
    running = true
    try {
      const summary = await tick()
      console.info('Alert monitor', summary)
      res.writeHead(204).end()
    } catch {
      console.error('Alert monitor check failed.')
      res.writeHead(503).end()
    } finally {
      running = false
    }
  })
}
