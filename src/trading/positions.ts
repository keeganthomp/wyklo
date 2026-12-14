import { usdValue } from './units.ts'
import type { Order, Receipt, TokenAccount } from './contracts.ts'
import { symbols, type Ticker, type Currency, assets, usdc, validUnits } from '../market/assets.ts'
import { rpc } from './execution.ts'
import { read, save } from '../shared/storage.ts'

interface Basis {
  atoms?: string
  units?: number
  cost: number
  realized: number
}
type Book = Partial<Record<Currency, Basis>>
export type Mark = (symbol: Currency) => number | undefined
const tokens = new Map<string, Currency>(symbols.map((s) => [assets[s].mint, s]))
tokens.set(usdc, 'USD')

// Migrate older fractional balances only when their atomic count is safe.
function held(position: Basis, symbol: Ticker) {
  if (position.atoms === '0' || validUnits(position.atoms)) return BigInt(position.atoms)
  const amount = Math.round((position.units ?? NaN) * 10 ** assets[symbol].decimals)
  return Number.isSafeInteger(amount) && amount >= 0 ? BigInt(amount) : 0n
}
export function updateBasis(book: Book, order: Order, result: Receipt) {
  const { symbol, buy, cash } = order
  const input = result.totalInputAmount ?? result.inputAmountResult
  const output = result.totalOutputAmount ?? result.outputAmountResult
  const { realized = 0, cost = 0 } = book[symbol] || {}
  const previous = book[symbol] ? held(book[symbol], symbol) : 0n
  const amounts = validUnits(input) && validUnits(output)
  const units = amounts ? BigInt(buy ? output : input) : 0n
  const usd = amounts ? usdValue(buy ? input : output, cash, 6) : NaN
  if (!units || !(usd > 0 && Number.isFinite(usd)) || (!buy && units > previous)) {
    // Losing coverage must not erase gains from earlier completed sales.
    book[symbol] = { atoms: '0', cost: 0, realized }
  } else if (buy) {
    book[symbol] = { atoms: String(previous + units), cost: (previous ? cost : 0) + usd, realized }
  } else {
    const left = previous - units
    const remaining = cost * (Number(left) / Number(previous))
    book[symbol] = {
      atoms: String(left),
      cost: remaining,
      realized: realized + (usd - cost * (Number(units) / Number(previous))),
    }
  }
}
const key = (address: string) => 'basis:' + address
export function recordBasis(address: string, order: Order, result: Receipt) {
  const book = read<Book>(key(address), {})
  updateBasis(book, order, result)
  save(key(address), book)
}
export function positions(balance: number, accounts: TokenAccount[], book: Book, mark: Mark) {
  if (!Number.isSafeInteger(balance) || balance < 0) throw Error('Invalid balance')
  const amounts: Partial<Record<Currency, bigint>> = { SOL: BigInt(balance) }
  for (const item of accounts) {
    const info = item.account.data.parsed?.info
    if (!info) continue
    const symbol = tokens.get(info.mint)
    if (symbol) amounts[symbol] = (amounts[symbol] || 0n) + BigInt(info.tokenAmount.amount)
  }
  return (Object.entries(amounts) as [Currency, bigint][])
    .filter(([, v]) => v > 0)
    .map(([symbol, units]) => {
      const pos = book[symbol]
      const cost = pos && symbol !== 'USD' && held(pos, symbol) === units ? pos.cost : undefined
      return {
        symbol,
        cost,
        get value() {
          return usdValue(units, mark(symbol) ?? NaN, symbol === 'USD' ? 6 : assets[symbol].decimals)
        },
        get pnl() {
          return this.value - (cost ?? NaN)
        },
      }
    })
}
export async function balances(address: string, mark: Mark) {
  const [native, accounts] = await Promise.all([
    rpc('getBalance', { address }),
    rpc('getTokenAccountsByOwner', { address }),
  ])
  const book = read<Book>(key(address), {})
  return {
    rows: positions(native.value, accounts.value, book, mark),
    realized: Object.values(book).reduce((acc, p) => acc + p.realized, 0),
  }
}
