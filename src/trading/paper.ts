import { isObject, isPositive } from '../shared/checks.ts'
import { assets, checkPricePrecision, isTicker, type Ticker, type Currency } from '../market/assets.ts'
import { money, price, quantity } from '../shared/format.ts'
import { isTime } from '../market/timeline.ts'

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
type Basis = Partial<Record<Ticker, { units: number; entry: number }>>
export interface PaperAccount {
  funds: Partial<Record<Currency, number>>
  orders: PaperOrder[]
  history: PaperFill[]
  basis?: Basis
}
const historyLimit = 200
const source = (order: PaperOrder) => (order.buy ? 'USD' : order.symbol)
const received = (order: PaperOrder, mark: number) =>
  order.buy ? order.amount / mark : order.amount * mark
export const tradeValue = (o: PaperOrder & { mark?: number }) =>
  o.buy ? o.amount : o.amount * (o.mark || o.limit)
export const newAccount = (): PaperAccount => ({ funds: { USD: 10000 }, orders: [], history: [] })
// Remove only floating-point dust relative to the original balance.
function remainder(funds: number, spent: number) {
  const rest = funds - spent
  return rest <= funds * Number.EPSILON * 4 ? 0 : rest
}
export function available(account: PaperAccount, unit: Currency) {
  const reserved = account.orders.reduce((sum, o) => sum + (unit === source(o) ? o.amount : 0), 0)
  return remainder(account.funds[unit] || 0, reserved)
}

const record = (value: unknown): value is object =>
  isObject(value) && Object.getPrototypeOf(value) === Object.prototype
function validOrder(o: PaperOrder) {
  return (
    record(o) &&
    isTicker(o.symbol) &&
    typeof o.buy === 'boolean' &&
    isPositive(o.amount) &&
    (o.limit === 0 || isPositive(o.limit))
  )
}
function validFill(f: PaperFill) {
  return (
    validOrder(f) &&
    Object.keys(f).length === 7 &&
    isPositive(f.mark) &&
    isPositive(f.receive) &&
    f.receive === received(f, f.mark) &&
    isTime(f.at)
  )
}

// Treat saved JSON as untrusted before using symbols or entries in the UI.
export function isPaperAccount(value: unknown): value is PaperAccount {
  if (!record(value)) return false
  const { funds, orders, history, basis: book } = value as PaperAccount
  if (
    Object.keys(value).length !== (book === undefined ? 3 : 4) ||
    !record(funds) ||
    !Array.isArray(orders) ||
    !Array.isArray(history) ||
    history.length > historyLimit
  )
    return false
  for (const [unit, amount] of Object.entries(funds))
    if ((unit !== 'USD' && !isTicker(unit)) || (amount !== 0 && !isPositive(amount))) return false
  // A small remaining reservation can inherit rounding from much larger
  // debits. Use the original scale when validating a saved account only.
  const debits: PaperAccount['funds'] = {}
  for (const trade of history) {
    if (!validFill(trade)) return false
    const unit = source(trade)
    debits[unit] = (debits[unit] ?? 0) + trade.amount
  }
  const tolerance = Number.EPSILON * 4 * (orders.length + history.length)
  const reserved: PaperAccount['funds'] = {}
  for (const o of orders) {
    if (!validOrder(o) || !o.limit || Object.keys(o).length !== 4) return false
    const unit = source(o)
    const total = (reserved[unit] ?? 0) + o.amount
    const balance = funds[unit]
    if (!isPositive(total) || balance === undefined) return false
    const scale = Math.max(total, debits[unit] ?? 0)
    if (total - balance > scale * tolerance) {
      // The larger debit may have aged out of a full history. Accept only
      // balances that still agree at the currency's displayed precision.
      const digits = unit === 'USD' ? 2 : assets[unit].decimals
      if (history.length < historyLimit || total.toFixed(digits) !== balance.toFixed(digits))
        return false
    }
    reserved[unit] = total
  }
  if (book === undefined) return true
  if (!record(book)) return false
  for (const [symbol, row] of Object.entries(book))
    if (
      !isTicker(symbol) ||
      !record(row) ||
      Object.keys(row).length !== 2 ||
      !isPositive(row.units) ||
      !isPositive(row.entry)
    )
      return false
  return true
}

// Reservations don't change ownership. Only a fill can move the average entry.
function updateBasis(book: Basis, trade: PaperFill, held: number) {
  const { symbol, buy, amount, receive, mark } = trade
  const prior = book[symbol]
  if (!held && buy) {
    book[symbol] = { units: receive, entry: mark }
  } else if (prior?.units !== held || !isPositive(prior.entry)) {
    delete book[symbol]
  } else if (buy) {
    const units = held + receive
    const entry = (prior.entry * held + amount) / units
    book[symbol] = { units, entry }
  } else {
    const units = remainder(held, amount)
    if (units) prior.units = units
    else delete book[symbol]
  }
}

// Older accounts have only a capped fill log. Replay at most once and never
// infer a cost from a truncated history or a balance that doesn't reconcile.
function legacyBasis(history: PaperFill[]) {
  const book: Basis = {}
  if (history.length >= historyLimit) return book
  for (let i = history.length - 1; i >= 0; i--) {
    const trade = history[i]
    if (!validFill(trade)) return {}
    const held = book[trade.symbol]?.units ?? 0
    if (!trade.buy && remainder(trade.amount, held)) return {}
    updateBasis(book, trade, held)
  }
  return book
}
const basis = (account: PaperAccount) => (account.basis ??= legacyBasis(account.history))

export function paperPosition(account: PaperAccount, symbol: Ticker) {
  const units = account.funds[symbol] ?? 0
  if (!isPositive(units)) return
  const row = basis(account)[symbol]
  return row?.units === units && isPositive(row.entry) ? { units, entry: row.entry } : { units }
}

function fill(account: PaperAccount, order: PaperOrder, mark: number) {
  const { symbol, amount, buy } = order
  const from = source(order)
  const to = buy ? symbol : 'USD'
  const receive = received(order, mark)
  const balance = account.funds[to] || 0
  if (!(receive > 0 && Number.isFinite(balance + receive) && balance + receive > balance)) return false
  const left = remainder(account.funds[from]!, amount)
  if (!(left < account.funds[from]!)) return false
  const trade = { ...order, mark, receive, at: Date.now() }
  updateBasis(basis(account), trade, account.funds[symbol] ?? 0)
  account.funds[from] = left
  account.funds[to] = balance + receive
  account.history.unshift(trade)
  account.history.length = Math.min(historyLimit, account.history.length)
  return true
}
function crosses(o: Pick<PaperOrder, 'buy' | 'limit'>, mark: number) {
  return !o.limit || (o.buy ? o.limit >= mark : o.limit <= mark)
}
// A limit past the market would trade at once, for a worse price than a market order needs. Every place that
// takes one says the same thing instead, or nothing when it is fine.
export function limitIssue(o: Pick<PaperOrder, 'symbol' | 'buy' | 'limit'>, mark: number) {
  return crosses(o, mark) ? `Set a price ${o.buy ? 'below' : 'above'} ${price(o.symbol, mark)}` : ''
}
// Somewhere sensible to start: about 1% better than the market, in round numbers.
export function suggestLimit(symbol: Ticker, buy: boolean, mark: number) {
  return Number((mark * (buy ? 0.99 : 1.01)).toPrecision(3)).toFixed(assets[symbol].digits)
}
// Paper requests use dollars. The ledger reserves asset quantities for sells.
export function paperSize(
  buy: boolean,
  dollars: number,
  unitPrice: number,
  balance: number,
  fraction = 0,
) {
  if (fraction) {
    if (!(fraction > 0 && fraction <= 1)) throw Error('Invalid fraction')
    return balance * fraction
  }
  if (buy) return dollars
  if (!isPositive(unitPrice)) throw Error('Price unavailable')
  return dollars / unitPrice
}
// Clamp the same tiny rounding excess in a preview and its eventual debit.
export function paperDebit(unit: Currency, amount: number, balance: number) {
  if (!isPositive(amount)) throw Error('Invalid order')
  if (amount > balance) {
    if (!balance || remainder(amount, balance)) {
      const funds = unit === 'USD' ? money(balance) : quantity(unit, balance)
      throw Error('Only ' + funds + ' available')
    }
    return balance
  }
  return amount
}
export function place(account: PaperAccount, order: PaperOrder, mark: number) {
  if (!isPositive(mark)) throw Error('Price unavailable')
  if (!validOrder(order)) throw Error('Invalid order')
  const { amount } = order
  const unit = source(order)
  const debit = paperDebit(unit, amount, available(account, unit))
  if (debit !== amount) order = { ...order, amount: debit }
  if (crosses(order, mark)) {
    if (!fill(account, order, mark)) throw Error('Amount outside the supported range')
    return 'Paper order filled'
  }
  account.orders.push(order)
  return 'Paper limit order placed'
}

// Keep the exact reservation. Replacing the object invalidates any other
// open edits, even when two orders have identical prices and amounts.
export function replaceLimit(
  account: PaperAccount,
  order: PaperOrder,
  target: number,
  mark: number | undefined,
) {
  const index = account.orders.indexOf(order)
  if (index < 0 || !validOrder(order) || !order.limit) throw Error('This order changed or was filled.')
  if (mark === undefined || !isPositive(mark)) throw Error('Waiting for a fresh price.')
  if (!isPositive(target)) throw Error('Enter a positive limit price.')
  checkPricePrecision(order.symbol, target)
  if (target === order.limit) throw Error('Choose a different limit price.')
  if (crosses(order, mark)) throw Error('The market reached this order. Check its status.')
  const next = { ...order, limit: target }
  const issue = limitIssue(next, mark)
  if (issue) throw Error(issue)
  account.orders[index] = next
  return next
}

export function settle(account: PaperAccount, symbol: Ticker, mark: number) {
  if (!account.orders.length || !isPositive(mark)) return 0
  if (!account.orders.some((o) => o.symbol === symbol && crosses(o, mark))) return 0
  const n = account.orders.length
  account.orders = account.orders.filter((o) => {
    if (o.symbol !== symbol || !crosses(o, mark)) return true
    return !fill(account, o, mark)
  })
  return n - account.orders.length
}
