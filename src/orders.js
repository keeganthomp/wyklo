import { assets, usdc, dollarCents, spendUnits, validUnits, usdValue } from './assets.js'
import { fresh, validUntil } from './market.js'
const api = 'https://api.jup.ag/swap/v2/'
export function liveOrder(symbol, buy, input, mark, cash, fixedSale) {
  if (typeof buy !== 'boolean' || !Object.hasOwn(assets, symbol)) throw Error('Invalid order')
  const cents = dollarCents(input)
  if (![mark, cash].every((v) => v > 0 && Number.isFinite(v)))
    throw Error('Waiting for a fresh dollar price. Try again.')
  const { mint, decimals } = assets[symbol]
  if (fixedSale !== undefined && (buy || !validUnits(fixedSale))) throw Error('Invalid sale size')
  const amount = fixedSale ?? spendUnits(cents, buy ? cash : mark, buy ? 6 : decimals)
  const [inputMint, outputMint] = buy ? [usdc, mint] : [mint, usdc]
  return {
    symbol,
    buy,
    mark,
    cash,
    dollars: Number(cents) / 100,
    inputMint,
    outputMint,
    amount,
  }
}
export function marketOrder(market, symbol, buy, input, fixedSale) {
  const asset = market.quotes[symbol]
  const order = liveOrder(symbol, buy, input, fresh(asset), fresh(market.cash), fixedSale)
  order.validUntil = Math.min(validUntil(asset), validUntil(market.cash))
  return order
}
function dollarValue(order, units, assetSide) {
  if (!validUnits(units)) return NaN
  const decimals = assetSide ? assets[order.symbol].decimals : 6
  return usdValue(units, assetSide ? order.mark : order.cash, decimals)
}
export const proceeds = (order, units) => dollarValue(order, units, order.buy)
export const spent = (order) => dollarValue(order, order.amount, !order.buy)

// Compare the two legs at the same reference prices. Quoted output already
// reflects trading fees. Only subtract separately billed costs once.
export function estimate(order, q, solPrice) {
  const input = spent(order)
  const { mark, buy } = order
  const fill = mark * (buy ? input / q.value : q.value / input)
  if (!(fill > 0 && Number.isFinite(fill))) throw Error('Invalid fill estimate')
  const fees = ['signatureFee', 'prioritizationFee', 'rentFee'].reduce((sum, key) => {
    const payer = q[key + 'Payer']
    const cost = q[key + 'Lamports']
    if (payer && payer !== q.taker) return sum
    return sum + (Number.isSafeInteger(cost) && cost >= 0 ? cost : NaN)
  }, 0)
  const network = q.taker ? (fees === 0 ? 0 : solPrice > 0 ? (fees * solPrice) / 1e9 : NaN) : NaN
  const net = q.value - (Number.isFinite(network) ? network : 0)
  return { input, fill, network, net, difference: net - input }
}

export async function getOrder(order, signal, taker) {
  const { inputMint, outputMint, amount } = order
  const params = new URLSearchParams({ inputMint, outputMint, amount })
  if (taker) params.set('taker', taker)
  const start = Date.now()
  const timeout = AbortSignal.timeout(taker ? 7000 : 3000)
  const res = await fetch(api + 'order?' + params, {
    cache: 'no-store',
    priority: taker ? 'high' : 'auto',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (res.status === 429) {
    retryAt = Date.now() + 15000
    throw Error('Price requests busy. Try again shortly.')
  }
  if (!res.ok) throw Error('Price unavailable. Try again shortly.')
  const q = await res.json()
  const expires = Math.min(
    start + (taker ? 15000 : 8000),
    q.expireAt ? Date.parse(q.expireAt) : Infinity,
  )
  if (q.errorCode === 1) throw Error('Check your available balance.')
  if (q.errorCode === 2) throw Error('Your wallet needs funds for network fees.')
  if (
    q.inputMint !== inputMint ||
    q.outputMint !== outputMint ||
    q.inAmount !== amount ||
    (q.swapMode && q.swapMode !== 'ExactIn') ||
    q.error ||
    q.errorCode ||
    !validUnits(q.outAmount) ||
    !(expires > Date.now()) ||
    (taker &&
      (q.taker !== taker ||
        !q.transaction ||
        typeof q.requestId !== 'string' ||
        !q.requestId ||
        q.swapMode !== 'ExactIn' ||
        !validUnits(q.otherAmountThreshold) ||
        BigInt(q.otherAmountThreshold) > BigInt(q.outAmount)))
  )
    throw Error('No matching price. Please refresh.')
  const value = proceeds(order, q.outAmount)
  if (!Number.isFinite(value) || value <= 0) throw Error('Invalid price. Please refresh.')
  return { ...q, taker, requested: start, op: undefined, token: undefined, value, expires }
}

// A preview may be promoted to review only for the same connected wallet and exact input.
export function prepareOrder(order, signal, taker) {
  return { order, taker, started: performance.now(), result: getOrder(order, signal, taker) }
}

export async function reviewOrder(prepared, order, signal, taker) {
  const old = prepared?.order
  const recent = () => performance.now() - prepared.started < 1500
  if (
    taker &&
    prepared?.taker === taker &&
    recent() &&
    old.inputMint === order.inputMint &&
    old.outputMint === order.outputMint &&
    old.amount === order.amount &&
    old.dollars === order.dollars
  ) {
    const q = await prepared.result
    signal.throwIfAborted()
    if (q.expires > Date.now() + 3000 && recent()) return { ...q, value: proceeds(order, q.outAmount) }
  }
  return getOrder(order, signal, taker)
}

// Reserve capacity for price updates and reviews. Allow short bursts while
// editing instead of imposing a multi-second delay on every new amount.
const requests = []
let retryAt = 0
function waitForSlot(now) {
  while (requests.length && requests[0] <= now - 60000) requests.shift()
  return Math.max(retryAt - now, requests.length >= 12 ? requests[0] + 60000 - now : 0)
}
export function watchQuote(build, show, getTaker, solPrice) {
  let prepared,
    expiry,
    stopped = false
  const controller = new AbortController()
  const { signal } = controller
  let timer = setTimeout(refresh, 160)
  function publish(quote) {
    clearTimeout(expiry)
    if (quote) expiry = setTimeout(() => publish(null), quote.expires - Date.now())
    show(quote)
  }
  async function refresh() {
    if (stopped) return
    const wait = waitForSlot(Date.now())
    if (wait > 0) {
      publish(null)
      timer = setTimeout(refresh, wait)
      return
    }
    let delay = 5000
    try {
      const order = build()
      requests.push(Date.now())
      prepared = prepareOrder(order, signal, getTaker?.())
      const q = await prepared.result
      if (stopped) return
      const expires = Math.min(q.expires, q.requested + 8000, order.validUntil ?? Infinity)
      if (expires <= Date.now() || prepared.taker !== getTaker?.()) throw Error('Price expired')
      publish({ ...estimate(order, q, solPrice?.()), order, value: q.value, expires })
      delay = Math.max(1000, expires - Date.now() - 2000)
    } catch {
      if (stopped) return
      prepared = undefined
      publish(null)
    }
    if (!stopped) timer = setTimeout(refresh, delay)
  }
  return (handoff = false) => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    clearTimeout(expiry)
    if (handoff && prepared?.taker) return prepared
    controller.abort()
  }
}

// Reprice the original quantity. Re-converting a constant dollar size on each
// check would cancel out the very market move the alert is watching for.
export async function saleValue(market, { s, dollars, amount }) {
  if (waitForSlot(Date.now()) > 0) return
  const order = marketOrder(market, s, false, dollars.toFixed(2), amount)
  const q = await getOrder(order)
  if (Date.now() < order.validUntil) return q.value
}
