import { assets, maxUnits, type Ticker } from '../market/assets.ts'

// Use the complete decimal quote, including exponent notation. Only the
// final integer division may truncate the number of input units.
function unitPrice(rate: number, decimals: number): [bigint, number] {
  const [base, exponent = 0] = String(rate).split('e')
  const [whole, fraction = ''] = base.split('.')
  return [BigInt(whole + fraction), decimals + fraction.length - Number(exponent)]
}
// A paper holding may have finer precision than its on-chain representation.
export function holdingUnits(symbol: Ticker, quantity: number, shares = 1) {
  const [coefficient, scale] = unitPrice(quantity / shares, -assets[symbol].decimals)
  return String(scale > 0 ? coefficient / 10n ** BigInt(scale) : coefficient * 10n ** BigInt(-scale))
}
export function usdValue(units: string | bigint, rate: number, decimals: number) {
  if (!(rate > 0 && Number.isFinite(rate))) return NaN
  const [price, scale] = unitPrice(rate, decimals)
  return Number(BigInt(units) * price + 'e' + -scale)
}
export function spendUnits(cents: bigint, rate: number, decimals: number) {
  const [coefficient, scale] = unitPrice(rate, decimals - 2)
  const amount =
    (cents * 10n ** BigInt(Math.max(0, scale))) / (coefficient * 10n ** BigInt(Math.max(0, -scale)))
  if (!amount || amount > maxUnits) throw Error('Amount outside the supported range')
  return String(amount)
}
