import {
  type Ticket,
  type MarketQuote,
  type Submission,
  type Result,
  type Receipt,
  receiptTimeoutMs,
  validTiming,
  type RpcValues,
  quoteHeadroomMs,
} from './contracts.ts'
import { toBase64 } from '../shared/bytes.ts'
import { apiUrl } from '../shared/hosts.ts'

export async function api<T>(body: object, token?: string, timeout = 10000): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  const res = await fetch(apiUrl('/api/trade'), {
    method: 'POST',
    headers,
    priority: 'high',
    redirect: 'error',
    cache: 'no-store',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  })
  if (!res.ok)
    throw Object.assign(
      Error(
        res.status === 429 ? 'Too many requests. Try again shortly.' : 'Trading service unavailable.',
      ),
      { status: res.status },
    )
  return res.json()
}
export const rpc = <M extends keyof RpcValues>(
  method: M,
  args: M extends 'getSignatureStatuses' ? { signature: string } : { address: string },
) => api<{ value: RpcValues[M] }>({ op: 'rpc', method, ...args })
export async function dispatch(q: Submission, bytes: Uint8Array, order: Ticket, token?: string) {
  const { requestId, taker, intent, op = 'market' } = q
  const result = await api<Result>(
    {
      op,
      intent,
      started: q.started,
      requestId,
      taker,
      lastValidBlockHeight: !q.op ? q.lastValidBlockHeight : undefined,
      terms: q.op === 'price' ? q.terms : undefined,
      orderId: q.op === 'cancel' ? q.orderId : undefined,
      symbol: order.symbol,
      buy: order.buy,
      cents: Math.round(order.dollars * 100),
      target: order.target,
      signedTransaction:
        ('toBase64' in bytes && typeof bytes.toBase64 === 'function' ? bytes.toBase64() : undefined) ??
        toBase64(bytes),
    },
    token,
    receiptTimeoutMs,
  )
  if (result.blocked) return result
  if (!result.signature || (op === 'market' && (result.status !== 'Success' || result.code !== 0)))
    throw Error('Unconfirmed')
  return result
}

// Keep bounded measurements in memory. No addresses, signatures or order sizes.
const samples = new Map<string, number[]>()
export function measure(name: string, start: number, end = performance.now()) {
  if (end < start) return
  sample(name, end - start)
  try {
    performance.clearMeasures(name)
    performance.measure(name, { start, end })
  } catch {
    // User Timing is optional. A signed order must still proceed.
  }
}
export function measureReceipt(signedAt: number, { timing }: Receipt) {
  const end = performance.now()
  if (validTiming(timing)) {
    sample('Submission', timing.submissionMs)
    sample('Confirmation', timing.confirmationMs)
  }
  measure('Signed to receipt', signedAt, end)
}
export function sample(name: string, value: number) {
  if (!Number.isFinite(value)) return
  const list = samples.get(name) || []
  if (list.length === 100) list.shift()
  list.push(value)
  samples.set(name, list)
}
export function metrics() {
  return [...samples].map(([name, values]) => {
    const sorted = [...values].sort((a, b) => a - b)
    const percentile = (p: number) => sorted[Math.ceil(p * sorted.length) - 1]
    return {
      name,
      count: values.length,
      median: percentile(0.5),
      p95: percentile(0.95),
      mean: values.reduce((a, b) => a + b) / values.length,
    }
  })
}

export function budget(address: string, dollars: number, now = Date.now()) {
  if (!address || !Number.isSafeInteger(dollars) || dollars <= 0 || dollars > 10000)
    throw Error('Choose a whole dollar amount from $1 to $10,000.')
  let cents = dollars * 100
  const until = now + 600000
  function allowed(q: MarketQuote, order: Ticket) {
    const cost = Math.round(order.dollars * 100)
    return (
      q.taker === address &&
      !order.target &&
      Date.now() < until &&
      Number.isSafeInteger(cost) &&
      cost / 100 === order.dollars &&
      Number.isFinite(q.value) &&
      Number.isFinite(q.minimum) &&
      q.feeBps !== undefined &&
      Number.isFinite(q.feeBps) &&
      cost > 0 &&
      cost <= cents &&
      q.value >= order.dollars * 0.995 &&
      q.feeBps >= 0 &&
      q.feeBps <= 50 &&
      q.expires > Date.now() + quoteHeadroomMs &&
      q.minimum >= order.dollars * 0.99
    )
  }
  return {
    address,
    until,
    allowed,
    get remaining() {
      return cents / 100
    },
    reserve(q: MarketQuote, order: Ticket) {
      if (!allowed(q, order)) throw Error('Review this order manually.')
      const cost = Math.round(order.dollars * 100)
      cents -= cost
      let released = false
      return () => {
        if (!released) cents += cost
        released = true
      }
    },
  }
}
