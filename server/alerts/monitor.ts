import { setTimeout as wait } from 'node:timers/promises'
import { createServer } from 'node:http'
import { generateRequestDetails } from 'web-push'
import { assets, usdc } from '../../src/market/assets.ts'
import { validUntil } from '../../src/market/market.ts'
import type { AlertRule } from '../../src/shared/alert.ts'
import { getOrder } from '../../src/trading/orders.ts'
import { usdValue } from '../../src/trading/units.ts'
import { isSubscription } from './api.ts'
import { heliusPrices } from '../market/helius.ts'
import {
  active,
  markKey,
  needsRecord,
  type alertStore,
  type Delivery,
  type Marks,
  type Observation,
} from './store.ts'

type Store = Pick<ReturnType<typeof alertStore>, 'watched' | 'record' | 'delivered' | 'beat'>
type Sale = Required<Pick<AlertRule, 's' | 'amount'>>
type Result = Parameters<Store['delivered']>[1]

// Cloud Run stops a check after a minute, so stop starting new work before then.
const checkMs = 45000
// Every sale needs its own quote, and Jupiter allows about one every two seconds without a key.
// Past this many, sales take turns.
const quotesPerCheck = 6
const quoteGapMs = 2100

// Read the pools at the newest slot. A failed read leaves every rule armed.
async function priceMarks(heliusKey: string) {
  const observedAt = Date.now()
  const deadline = validUntil({ tickTime: observedAt })
  const prices = await heliusPrices(heliusKey)
  return new Map<string, Observation>(
    [...prices].map(([s, value]) => [markKey({ s }), { observedAt, validUntil: deadline, value }]),
  )
}

// A reference price can never stand in for a quote. Reuse the browser's
// mint, amount, output and expiry validation without supplying a wallet.
async function sale({ s: symbol, amount }: Sale, mark: Observation) {
  if (Date.now() >= mark.validUntil) return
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
// balances, quantities, device tokens or user-provided links.
export async function deliver({ subscription, message }: Delivery): Promise<Result> {
  if (!isSubscription(subscription)) return 'gone'
  const { id, at } = message
  const ttl = Math.min(120, Math.floor((at + 300000 - Date.now()) / 1000))
  if (ttl <= 0) return 'failed'
  let request
  try {
    request = generateRequestDetails(subscription, JSON.stringify(message), {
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

async function each<T>(items: Iterable<T>, deadline: number, task: (item: T) => Promise<void>) {
  const queue = [...items]
  async function work() {
    while (queue.length && Date.now() < deadline) await task(queue.shift()!)
  }
  await Promise.all(Array.from({ length: 20 }, work))
}

export function alertMonitor(
  store: Store,
  heliusKey: string,
  pause: (ms: number) => Promise<void> = wait,
) {
  // When each sale was last priced, so that the one waiting longest goes first.
  const quotedAt = new Map<string, number>()
  return async () => {
    const deadline = Date.now() + checkMs
    const totals = { browsers: 0, sent: 0, retry: 0, gone: 0, failed: 0 }
    let storageError = false
    const browsers = await store.watched()
    totals.browsers = browsers.size

    // The event is saved before it is sent, so a crash here can only repeat a notification.
    async function apply(marks: Marks) {
      const due = [...browsers].filter(([, state]) => needsRecord(state, marks))
      await each(due, deadline, async ([device]) => {
        try {
          for (const delivery of await store.record(device, marks)) {
            const result = await deliver(delivery)
            await store.delivered(delivery, result)
            totals[result]++
          }
        } catch {
          storageError = true
        }
      })
    }

    const sales = new Map<string, Sale>()
    let watching = false
    for (const state of browsers.values())
      for (const rule of active(state)) {
        watching = true
        if (rule.amount) sales.set(markKey(rule), { s: rule.s, amount: rule.amount })
      }
    const prices = watching ? await priceMarks(heliusKey).catch(() => undefined) : new Map()
    await apply(prices ?? new Map())

    for (const key of quotedAt.keys()) if (!sales.has(key)) quotedAt.delete(key)
    const turns = [...sales].sort(([a], [b]) => (quotedAt.get(a) ?? 0) - (quotedAt.get(b) ?? 0))
    for (const [i, [key, wanted]] of turns.slice(0, quotesPerCheck).entries()) {
      const mark = prices?.get(markKey({ s: wanted.s }))
      if (!mark) continue
      if (i) await pause(quoteGapMs)
      quotedAt.set(key, Date.now())
      const estimate = await sale(wanted, mark).catch(() => undefined)
      if (estimate) await apply(new Map([[key, estimate]]))
    }
    if (storageError) throw Error('Alert storage unavailable')
    if (!prices) throw Error('Prices unavailable')
    await store.beat()
    return { ...totals, sales: sales.size }
  }
}

// Only the private Cloud Run service handles this route. Invoker IAM authenticates
// the scheduler before requests reach the container. No request data selects work.
export function monitorServer(tick: () => Promise<unknown>) {
  let running = false
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.url !== '/tick' || req.method !== 'POST') return void res.writeHead(404).end()
    if (req.headers['transfer-encoding'] || Number(req.headers['content-length'] ?? 0) !== 0)
      return void res.writeHead(400).end()
    // The scheduler can start one check late and the next on time, so only an overlap is refused.
    if (running) return void res.writeHead(429).end()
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
