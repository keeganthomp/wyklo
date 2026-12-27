import { usdValue } from './units.ts'
import type { Balances, Order, Receipt } from './contracts.ts'
import { type Ticker, type Currency, assets, validUnits } from '../market/assets.ts'
import { read, save } from '../shared/storage.ts'

interface Basis {
  atoms?: string
  units?: number
  cost: number
  realized: number
}
type Book = Partial<Record<Currency, Basis>>
// The price of one unit, and how many of them each token counts as. See unitsPer in market.ts.
export type Rate = (symbol: Currency) => { mark?: number; per?: number }
// Migrate older fractional balances only when their atomic count is safe.
function heldUnits(position: Basis, symbol: Ticker) {
  if (position.atoms === '0' || validUnits(position.atoms)) return BigInt(position.atoms)
  const amount = Math.round((position.units ?? NaN) * 10 ** assets[symbol].decimals)
  return Number.isSafeInteger(amount) && amount >= 0 ? BigInt(amount) : 0n
}
// What left the wallet and what reached it, in base units.
export const amountsOf = (result: Receipt) => ({
  input: result.totalInputAmount ?? result.inputAmountResult,
  output: result.totalOutputAmount ?? result.outputAmountResult,
})
// What a wallet holds after an order, known from its receipt before Solana's nodes all agree.
export function balancesAfter(held: Balances, { symbol, buy }: Order, result: Receipt): Balances {
  const { input, output } = amountsOf(result)
  if (!validUnits(input) || !validUnits(output)) return held
  const [from, to]: Currency[] = buy ? ['USD', symbol] : [symbol, 'USD']
  const left = BigInt(held[from] ?? 0) - BigInt(input)
  return {
    ...held,
    [from]: String(left > 0n ? left : 0n),
    [to]: String(BigInt(held[to] ?? 0) + BigInt(output)),
  }
}
export function updateBasis(book: Book, order: Order, result: Receipt) {
  const { symbol, buy } = order
  const { input, output } = amountsOf(result)
  const { realized = 0, cost = 0 } = book[symbol] || {}
  const previous = book[symbol] ? heldUnits(book[symbol], symbol) : 0n
  const amounts = validUnits(input) && validUnits(output)
  const units = amounts ? BigInt(buy ? output : input) : 0n
  const usd = amounts ? usdValue(buy ? input : output, 1, 6) : NaN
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
export const decimalsOf = (symbol: Currency) => (symbol === 'USD' ? 6 : assets[symbol].decimals)
const key = (address: string) => 'basis:' + address
export function recordBasis(address: string, order: Order, result: Receipt) {
  const book = read<Book>(key(address), {})
  updateBasis(book, order, result)
  save(key(address), book)
}
export function positions(held: Balances, book: Book, rate: Rate) {
  return (Object.entries(held) as [Currency, string][])
    .filter(([, units]) => validUnits(units))
    .map(([symbol, units]) => {
      const pos = book[symbol]
      const cost =
        pos && symbol !== 'USD' && heldUnits(pos, symbol) === BigInt(units) ? pos.cost : undefined
      return {
        symbol,
        units: (Number(units) / 10 ** decimalsOf(symbol)) * (rate(symbol).per ?? NaN),
        cost,
        get value() {
          const { mark = NaN, per = NaN } = rate(symbol)
          return usdValue(units, mark * per, decimalsOf(symbol))
        },
      }
    })
}
export const holdings = (address: string, held: Balances, rate: Rate) =>
  positions(held, read<Book>(key(address), {}), rate)
