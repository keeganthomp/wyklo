import { isTicker, type Ticker, type Currency } from '../market/assets.ts'

export interface PaperOrder {
  symbol: Ticker
  buy: boolean
  amount: number
  limit: number
}
interface PaperFill extends PaperOrder {
  mark: number
  receive: number
  at: number
}
export interface PaperAccount {
  funds: Partial<Record<Currency, number>>
  orders: PaperOrder[]
  history: PaperFill[]
}
export const tradeValue = (o: PaperOrder & { mark?: number }) =>
  o.buy ? o.amount : o.amount * (o.mark || o.limit)
export const newAccount = (): PaperAccount => ({ funds: { USD: 10000 }, orders: [], history: [] })
// Remove only floating-point dust relative to the original balance.
function remainder(funds: number, spent: number) {
  const rest = funds - spent
  return rest <= funds * Number.EPSILON * 4 ? 0 : rest
}
export function available(account: PaperAccount, unit: Currency) {
  const reserved = account.orders.reduce(
    (sum, o) => sum + (unit === (o.buy ? 'USD' : o.symbol) ? o.amount : 0),
    0,
  )
  return remainder(account.funds[unit] || 0, reserved)
}
function fill(account: PaperAccount, order: PaperOrder, mark: number) {
  const { symbol, amount, buy } = order,
    from = buy ? 'USD' : symbol,
    to = buy ? symbol : 'USD'
  const receive = buy ? amount / mark : amount * mark
  const balance = account.funds[to] || 0
  if (!(receive > 0 && Number.isFinite(balance + receive) && balance + receive > balance)) return false
  const left = remainder(account.funds[from]!, amount)
  if (!(left < account.funds[from]!)) return false
  account.funds[from] = left
  account.funds[to] = balance + receive
  account.history.unshift({ ...order, mark, receive, at: Date.now() })
  account.history.length = Math.min(200, account.history.length)
  return true
}
export function crosses(o: Pick<PaperOrder, 'buy' | 'limit'>, mark: number) {
  return !o.limit || (o.buy ? o.limit >= mark : o.limit <= mark)
}
// Paper requests use dollars. The ledger reserves asset quantities for sells.
export function paperSize(buy: boolean, dollars: number, price: number, balance: number, fraction = 0) {
  if (fraction) {
    if (!(fraction > 0 && fraction <= 1)) throw Error('Invalid fraction')
    return balance * fraction
  }
  if (buy) return dollars
  if (!(price > 0 && Number.isFinite(price))) throw Error('Price unavailable')
  return dollars / price
}
// Clamp the same tiny rounding excess in a preview and its eventual debit.
export function paperDebit(unit: Currency, amount: number, balance: number) {
  if (!Number.isFinite(amount) || amount <= 0) throw Error('Invalid order')
  if (amount > balance) {
    if (!balance || remainder(amount, balance)) throw Error('Insufficient ' + unit + ' balance')
    return balance
  }
  return amount
}
export function place(account: PaperAccount, order: PaperOrder, mark: number) {
  const { symbol, amount, buy, limit } = order,
    unit = buy ? 'USD' : symbol
  if (!(mark > 0 && Number.isFinite(mark))) throw Error('Price unavailable')
  if (!isTicker(symbol) || typeof buy !== 'boolean' || !Number.isFinite(limit) || limit < 0)
    throw Error('Invalid order')
  const debit = paperDebit(unit, amount, available(account, unit))
  if (debit !== amount) order = { ...order, amount: debit }
  if (crosses(order, mark)) {
    if (!fill(account, order, mark)) throw Error('Amount outside the supported range')
    return 'Paper order filled'
  }
  account.orders.push(order)
  return 'Paper limit order placed'
}
export function settle(account: PaperAccount, symbol: Ticker, mark: number) {
  if (!account.orders.length || !(mark > 0 && Number.isFinite(mark))) return 0
  const n = account.orders.length
  account.orders = account.orders.filter((o) => {
    if (o.symbol !== symbol || !crosses(o, mark)) return true
    return !fill(account, o, mark)
  })
  return n - account.orders.length
}
