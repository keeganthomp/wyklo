import { spendUnits, usdValue } from './units.ts'
import { type Market, fresh, unitsPer, validUntil } from '../market/market.ts'
import { type Order, type Quote, quoteHeadroomMs } from './contracts.ts'
import type { Taker } from './wallet.ts'
import { errorText } from '../shared/format.ts'
import { type Ticker, assets, isTicker, usdc, dollarCents, validUnits } from '../market/assets.ts'

const api = 'https://api.jup.ag/swap/v2/'
const previewLifetimeMs = 8000
const refreshLeadMs = 2000
// Solana forgets a transaction about a minute after it was made. Leave time to send it.
const approvalMs = 45000
const sendingMs = 5000
// A cent or two. Jupiter's own choice can cost ten times that on a small SOL order.
const maxPriorityFee = '200000'
// Charts, quotes and fills all price assets in USDC, so one USDC counts as a dollar.
export function liveOrder(
  symbol: Ticker,
  buy: boolean,
  input: string,
  mark: number | undefined,
  fixedSale?: string,
  shares = 1,
) {
  if (typeof buy !== 'boolean' || !isTicker(symbol)) throw Error('Invalid order')
  const cents = dollarCents(input)
  if (mark === undefined || !(mark > 0 && Number.isFinite(mark)))
    throw Error('Waiting for a fresh dollar price. Try again.')
  const { mint, decimals } = assets[symbol]
  if (fixedSale !== undefined && (buy || !validUnits(fixedSale))) throw Error('Invalid sale size')
  const amount = fixedSale ?? spendUnits(cents, buy ? 1 : mark * shares, buy ? 6 : decimals)
  const [inputMint, outputMint] = buy ? [usdc, mint] : [mint, usdc]
  return {
    symbol,
    buy,
    mark,
    shares,
    dollars: Number(cents) / 100,
    inputMint,
    outputMint,
    amount,
  }
}
export function marketOrder(
  market: Market,
  symbol: Ticker,
  buy: boolean,
  input: string,
  fixedSale?: string,
) {
  const asset = market.quotes[symbol]
  const shares = unitsPer(symbol, asset)
  const order = liveOrder(symbol, buy, input, shares && fresh(asset), fixedSale, shares)
  return { ...order, validUntil: validUntil(asset) }
}
// The same order at a price of the person's choosing.
export function limitOrder(
  market: Market,
  symbol: Ticker,
  buy: boolean,
  input: string,
  limit: number,
  fixedSale?: string,
) {
  const shares = unitsPer(symbol, market.quotes[symbol])
  return liveOrder(symbol, buy, input, shares && limit, fixedSale, shares)
}
function dollarValue(order: Order, units: unknown, assetSide: boolean) {
  if (!validUnits(units)) return NaN
  const decimals = assetSide ? assets[order.symbol].decimals : 6
  return usdValue(units, assetSide ? order.mark * (order.shares ?? 1) : 1, decimals)
}
export const proceeds = (order: Order, units: unknown) => dollarValue(order, units, order.buy)
const spent = (order: Order) => dollarValue(order, order.amount, !order.buy)

// Compare the two legs at the same reference prices. Quoted output already
// reflects trading fees. Only subtract separately billed costs once.
export function estimate(order: Order, q: Quote, solPrice?: number) {
  const input = spent(order)
  const { mark, buy } = order
  const fill = mark * (buy ? input / q.value : q.value / input)
  if (!(fill > 0 && Number.isFinite(fill))) throw Error('Invalid fill estimate')
  const fees = (['signatureFee', 'prioritizationFee', 'rentFee'] as const).reduce((sum, key) => {
    const cost = q[`${key}Lamports`]
    return sum + (cost !== undefined && Number.isSafeInteger(cost) && cost >= 0 ? cost : NaN)
  }, 0)
  const network = q.taker
    ? fees === 0
      ? 0
      : solPrice !== undefined && solPrice > 0
        ? (fees * solPrice) / 1e9
        : NaN
    : NaN
  const net = q.value - (Number.isFinite(network) ? network : 0)
  return { input, fill, network, net, difference: net - input }
}

export async function getOrder(order: Order, signal?: AbortSignal, taker?: Taker) {
  const { inputMint, outputMint, amount } = order
  // A market maker has to sign after the wallet does. That is slower, and wallets warn about it.
  const params = new URLSearchParams({ inputMint, outputMint, amount, excludeRouters: 'jupiterz' })
  if (taker) {
    params.set('taker', taker.address)
    params.set('broadcastFeeType', 'maxCap')
    params.set('priorityFeeLamports', maxPriorityFee)
    // Some of Jupiter's routes still answer with version 0, which every wallet can sign.
    if (taker.signsV1) params.set('maxSupportedTransactionVersion', '1')
  }
  const start = Date.now()
  const timeout = AbortSignal.timeout(taker ? 7000 : 3000)
  const started = performance.now()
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
  const q: Quote & {
    expireAt?: string
    errorCode?: number
    error?: string
    inputMint: string
    outputMint: string
    inAmount: string
    swapMode?: string
  } = await res.json()
  // Some prices have a deadline of their own, in seconds.
  const deadline = q.expireAt === undefined ? Infinity : Number(q.expireAt) * 1000
  const expires = Math.min(start + (taker ? 15000 : previewLifetimeMs), deadline)
  const signBy = Math.min(start + approvalMs, deadline - sendingMs)
  // Indicative prices may omit protection. Never infer a floor from the expected output.
  const threshold =
    q.swapMode === 'ExactIn' &&
    validUnits(q.otherAmountThreshold) &&
    validUnits(q.outAmount) &&
    BigInt(q.otherAmountThreshold) <= BigInt(q.outAmount)
      ? q.otherAmountThreshold
      : undefined
  if (q.errorCode === 1) throw Error('Not enough in your wallet.')
  // Jupiter pays for some wallets that are low on SOL, but then it has to sign too.
  if (q.errorCode === 2 || (taker && q.transaction && q.signatureFeePayer !== taker.address))
    throw Error('Add a little SOL for the network fee.')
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
      (q.taker !== taker.address ||
        typeof q.transaction !== 'string' ||
        !q.transaction ||
        typeof q.requestId !== 'string' ||
        !q.requestId ||
        !threshold))
  )
    throw Error('No matching price. Please refresh.')
  const value = proceeds(order, q.outAmount)
  if (!Number.isFinite(value) || value <= 0) throw Error('Invalid price. Please refresh.')
  const quoteMs = performance.now() - started
  return {
    ...q,
    otherAmountThreshold: threshold,
    taker: taker?.address,
    requested: start,
    value,
    expires,
    signBy,
    quoteMs,
  }
}

// Retain the preview's exact inputs and both clocks across the handoff.
// A suspended tab or a wall-clock adjustment must not extend the reuse window.
export function prepareOrder(order: Order, signal?: AbortSignal, taker?: Taker) {
  const requested = Date.now()
  requests.push(requested)
  const controller = new AbortController()
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  return {
    order: { ...order },
    taker,
    requested,
    started: performance.now(),
    controller,
    taken: false,
    result: getOrder(order, active, taker),
  }
}

function reusable(prepared: PreparedOrder, order: Order, taker: Taker) {
  const old = prepared.order
  const now = Date.now()
  const age = performance.now() - prepared.started
  const limit = previewLifetimeMs - refreshLeadMs
  return (
    prepared.taker === taker &&
    old.symbol === order.symbol &&
    old.buy === order.buy &&
    old.inputMint === order.inputMint &&
    old.outputMint === order.outputMint &&
    old.amount === order.amount &&
    old.dollars === order.dollars &&
    (old.validUntil ?? Infinity) > now + quoteHeadroomMs &&
    age >= 0 &&
    age < limit &&
    now >= prepared.requested &&
    now - prepared.requested < limit
  )
}

function requireFresh(expires: number) {
  if (!(expires > Date.now() + quoteHeadroomMs)) throw Error('Price expired. Refresh to try again.')
}

export async function reviewOrder(
  prepared: PreparedOrder | undefined,
  order: Order,
  signal: AbortSignal,
  taker: Taker,
) {
  signal.throwIfAborted()
  const deadline = order.validUntil ?? Infinity
  requireFresh(deadline)
  if (prepared) {
    if (prepared.taken) throw Error('Price already reviewed. Refresh to try again.')
    prepared.taken = true
    if (reusable(prepared, order, taker)) {
      const abort = () => prepared.controller.abort()
      signal.addEventListener('abort', abort, { once: true })
      try {
        const q = await prepared.result
        signal.throwIfAborted()
        requireFresh(deadline)
        const expires = Math.min(q.expires, deadline, prepared.order.validUntil ?? Infinity)
        if (
          q.taker === taker.address &&
          expires > Date.now() + quoteHeadroomMs &&
          reusable(prepared, order, taker)
        )
          return { ...q, expires, value: proceeds(order, q.outAmount), reused: true }
      } finally {
        signal.removeEventListener('abort', abort)
      }
    } else prepared.controller.abort()
  }
  const q = await getOrder(order, signal, taker)
  signal.throwIfAborted()
  const expires = Math.min(q.expires, deadline)
  requireFresh(expires)
  return { ...q, expires, reused: false }
}

// Reserve capacity for price updates and reviews. Allow short bursts while
// editing instead of imposing a multi-second delay on every new amount.
const requests: number[] = []
let retryAt = 0
function waitForSlot(now: number) {
  while (requests.length && requests[0] <= now - 60000) requests.shift()
  return Math.max(retryAt - now, requests.length >= 12 ? requests[0] + 60000 - now : 0)
}
export type PreparedOrder = ReturnType<typeof prepareOrder>
export type ReviewedOrder = Awaited<ReturnType<typeof reviewOrder>>
export type Estimate = ReturnType<typeof estimate> & {
  order: Order
  value: number
  expires: number
  minimum?: number
  feeBps?: number
}
export function watchQuote(
  build: () => Order,
  show: (quote: Estimate | null, problem?: string) => void,
  getTaker?: () => Taker | undefined,
  solPrice?: () => number | undefined,
) {
  let prepared: PreparedOrder | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const controller = new AbortController()
  const { signal } = controller
  let timer = setTimeout(refresh, 160)
  function publish(quote: Estimate | null, problem?: string) {
    clearTimeout(expiry)
    if (quote) expiry = setTimeout(() => publish(null), quote.expires - Date.now())
    show(quote, problem)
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
      prepared = prepareOrder(order, signal, getTaker?.())
      const q = await prepared.result
      if (stopped) return
      const expires = Math.min(q.expires, q.requested + previewLifetimeMs, order.validUntil ?? Infinity)
      if (expires <= Date.now() || prepared.taker !== getTaker?.()) throw Error('Price expired')
      const minimum = q.otherAmountThreshold ? proceeds(order, q.otherAmountThreshold) : undefined
      publish({
        ...estimate(order, q, solPrice?.()),
        order,
        value: q.value,
        expires,
        minimum,
        feeBps: q.feeBps,
      })
      delay = Math.max(1000, expires - Date.now() - refreshLeadMs)
    } catch (e) {
      if (stopped) return
      prepared = undefined
      publish(null, errorText(e, ''))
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
    return undefined
  }
}

// Reprice the original quantity. Re-converting a constant dollar size on each
// check would cancel out the very market move the alert is watching for.
export async function saleValue(
  market: Market,
  { s, dollars, amount }: { s: Ticker; dollars: number; amount: string },
) {
  if (waitForSlot(Date.now()) > 0) return
  const order = marketOrder(market, s, false, dollars.toFixed(2), amount)
  const q = await prepareOrder(order).result
  return Date.now() < order.validUntil ? q.value : undefined
}
