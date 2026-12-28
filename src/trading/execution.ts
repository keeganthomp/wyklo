import type { Ticker } from '../market/assets.ts'
import type {
  Balances,
  Order,
  OrderState,
  Quote,
  Result,
  Signable,
  Signed,
  Submission,
  Ticket,
} from './contracts.ts'
import type { Taker } from './wallet.ts'
import { toBase64 } from '../shared/bytes.ts'
import { HttpError, post } from '../shared/api.ts'

// The server allows itself 40 seconds for an order.
const receiptTimeoutMs = 45000

async function api<T>(body: object, timeout?: number): Promise<T> {
  const res = await post('/api/trade', body, {
    timeout,
    priority: 'high',
    redirect: 'error',
    cache: 'no-store',
  })
  if (res.ok) return res.json()
  throw new HttpError('Trading unavailable.', res)
}
export const readBalances = (address: string) => api<Balances>({ op: 'balances', address })
// The markets that real money can't trade from where this person is.
export const readClosed = () => api<Ticker[]>({ op: 'closed' })
export const readOrder = (order: {
  intent: string
  signature?: string
  lastValidBlockHeight?: number
}) => api<OrderState>({ op: 'status', ...order })

// Long enough for a sleeping fee wallet to wake.
const coverPauseMs = 20_000
let coverAfter = 0
// Jupiter's order with Wyklo paying the network fee, when it can. Undefined means the wallet pays, as it would
// without Wyklo, so trouble here never stops a trade.
export async function coveredOrder({ symbol, buy, amount }: Order, taker: Taker) {
  if (Date.now() < coverAfter) return undefined
  const { address, signsV1 } = taker
  const body = { op: 'order', taker: address, signsV1, symbol, buy, amount }
  try {
    return (await api<Quote | null>(body, 4000)) ?? undefined
  } catch {
    coverAfter = Date.now() + coverPauseMs
    return undefined
  }
}
// Wyklo's signature on an order the wallet has signed. Nothing has been sent yet.
export async function coverFee({ taker, transaction, cover }: Signable, { bytes, adapted }: Signed) {
  const { until, opens, seal } = cover!
  const body = { op: 'cover', taker, until, opens, seal }
  const result = await api<{ transaction: string } | { status: 'Changed' | 'Refused' }>({
    ...body,
    signedTransaction: toBase64(bytes),
    ...(adapted && { transaction }),
  }).catch(() => ({ status: 'Refused' as const }))
  // The next price comes without the offer, so trying again works.
  if (!('transaction' in result)) coverAfter = Date.now() + coverPauseMs
  return result
}

export async function dispatch(
  q: Submission,
  { bytes, adapted }: Signed,
  order: Ticket,
): Promise<Result> {
  const { requestId, taker, intent, started, lastValidBlockHeight } = q
  const body = {
    op: 'market',
    intent,
    started,
    requestId,
    taker,
    lastValidBlockHeight,
    symbol: order.symbol,
    buy: order.buy,
    cents: Math.round(order.dollars * 100),
    signedTransaction: toBase64(bytes),
    // What the wallet was given, so the server can tell what it changed.
    transaction: adapted ? q.transaction : undefined,
  }
  try {
    return await api<Result>(body, receiptTimeoutMs)
  } catch (e) {
    // The server answers these before it looks at an order.
    if (e instanceof HttpError && [400, 403, 429, 451].includes(e.status)) return { status: 'Refused' }
    throw e
  }
}
