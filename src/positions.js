import { assets, usdc, validUnits, usdValue } from './assets.js'
import { rpc } from './execution.js'
import { read, save } from './core.js'
const tokens = new Map(Object.entries(assets).map(([s, a]) => [a.mint, s]))
tokens.set(usdc, 'USD')

// Migrate older fractional balances only when their atomic count is safe.
function held(position, symbol) {
  if (position.atoms === '0' || validUnits(position.atoms)) return BigInt(position.atoms)
  const amount = Math.round(position.units * 10 ** assets[symbol].decimals)
  return Number.isSafeInteger(amount) && amount >= 0 ? BigInt(amount) : 0n
}
export function updateBasis(book, order, result) {
  const { symbol, buy, cash } = order
  const input = result.totalInputAmount ?? result.inputAmountResult
  const output = result.totalOutputAmount ?? result.outputAmountResult
  const { realized = 0, cost = 0 } = book[symbol] || {}
  const previous = book[symbol] ? held(book[symbol], symbol) : 0n
  const units = validUnits(input) && validUnits(output) ? BigInt(buy ? output : input) : 0n
  const usd = units && usdValue(buy ? input : output, cash, 6)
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
const key = (address) => 'basis:' + address
export function recordBasis(address, order, result) {
  const book = read(key(address), {})
  updateBasis(book, order, result)
  save(key(address), book)
}
export function positions(balance, accounts, book, mark) {
  if (!Number.isSafeInteger(balance) || balance < 0) throw Error('Invalid balance')
  const amounts = { SOL: BigInt(balance) }
  for (const item of accounts) {
    const info = item.account.data.parsed?.info
    const symbol = tokens.get(info?.mint)
    if (symbol) amounts[symbol] = (amounts[symbol] || 0n) + BigInt(info.tokenAmount.amount)
  }
  return Object.entries(amounts)
    .filter(([, v]) => v > 0)
    .map(([symbol, units]) => {
      const value = usdValue(units, mark(symbol), assets[symbol]?.decimals ?? 6),
        pos = book[symbol]
      const cost = pos && symbol !== 'USD' && held(pos, symbol) === units ? pos.cost : undefined
      return { symbol, value, cost, pnl: value - cost }
    })
}
export async function balances(address, mark) {
  const [native, accounts] = await Promise.all(
    ['getBalance', 'getTokenAccountsByOwner'].map((method) => rpc(method, { address })),
  )
  const book = read(key(address), {})
  return {
    rows: positions(native.value, accounts.value, book, mark),
    realized: Object.values(book).reduce((acc, p) => acc + p.realized, 0),
  }
}
