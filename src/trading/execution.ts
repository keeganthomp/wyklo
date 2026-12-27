import type { Ticker } from '../market/assets.ts'
import type { Balances, OrderState, Result, Signed, Submission, Ticket } from './contracts.ts'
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
