export async function api(body, token, timeout = 10000) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  const res = await fetch('/api/trade', {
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
export const rpc = (method, args) => api({ op: 'rpc', method, ...args })
export async function dispatch(q, bytes, order, token) {
  const { requestId, taker, intent, lastValidBlockHeight, op = 'market', terms, orderId } = q
  const result = await api(
    {
      op,
      intent,
      started: q.started,
      requestId,
      taker,
      lastValidBlockHeight,
      terms,
      orderId,
      symbol: order.symbol,
      buy: order.buy,
      cents: Math.round(order.dollars * 100),
      target: order.target,
      signedTransaction: bytes.toBase64?.() ?? btoa(String.fromCharCode(...bytes)),
    },
    token,
    45000,
  )
  if (result.blocked) return result
  if (!result.signature || (op === 'market' && (result.status !== 'Success' || result.code !== 0)))
    throw Error('Unconfirmed')
  return result
}

// Keep bounded measurements in memory. No addresses, signatures or order sizes.
const samples = new Map()
export function measure(name, start) {
  const ms = performance.now() - start
  performance.clearMeasures(name)
  performance.measure(name, { start })
  sample(name, ms)
}
export function sample(name, value) {
  if (!Number.isFinite(value)) return
  const list = samples.get(name) || []
  if (list.length === 100) list.shift()
  list.push(value)
  samples.set(name, list)
}
export function metrics() {
  return [...samples].map(([name, values]) => {
    const sorted = [...values].sort((a, b) => a - b)
    const percentile = (p) => sorted[Math.ceil(p * sorted.length) - 1]
    return {
      name,
      count: values.length,
      median: percentile(0.5),
      p95: percentile(0.95),
      mean: values.reduce((a, b) => a + b) / values.length,
    }
  })
}

export function budget(address, dollars, now = Date.now()) {
  if (!address || !Number.isSafeInteger(dollars) || dollars <= 0 || dollars > 10000)
    throw Error('Choose a whole dollar amount from $1 to $10,000.')
  let cents = dollars * 100
  const until = now + 600000
  function allowed(q, order) {
    const cost = Math.round(order.dollars * 100)
    return (
      q.taker === address &&
      !order.target &&
      Date.now() < until &&
      Number.isSafeInteger(cost) &&
      cost / 100 === order.dollars &&
      Number.isFinite(q.value) &&
      Number.isFinite(q.minimum) &&
      Number.isFinite(q.feeBps) &&
      cost > 0 &&
      cost <= cents &&
      q.value >= order.dollars * 0.995 &&
      q.feeBps >= 0 &&
      q.feeBps <= 50 &&
      q.expires > Date.now() + 3000 &&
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
    reserve(q, order) {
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
