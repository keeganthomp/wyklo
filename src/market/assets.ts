import { keys, hasKey } from '../shared/keys.ts'

export const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
// Every market the app offers. Add one with `npm run market -- TICKER MINT`.
// The pool sets the live price: its deepest Orca or Raydium concentrated pool
// against USDC or SOL. Digits are the decimals shown in prices.
export const assets = {
  SOL: {
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    pool: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
    digits: 3,
    decimals: 9,
  },
  BTC: {
    name: 'Bitcoin \u00b7 Portal WBTC',
    mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
    pool: 'B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA',
    digits: 2,
    decimals: 8,
  },
  ETH: {
    name: 'Ethereum \u00b7 Portal ETH',
    mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
    pool: 'HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF',
    digits: 2,
    decimals: 8,
  },
  JUP: {
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    pool: 'C1MgLojNLWBKADvu9BHdtgzz1oZX4dZ5zGdGcgvvW8Wz',
    digits: 5,
    decimals: 6,
  },
  RAY: {
    name: 'Raydium',
    mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
    pool: '2AXXcN6oN9bBT5owwmTH53C7QHUXvhLeu718Kqt8rvY2',
    digits: 4,
    decimals: 6,
  },
  BONK: {
    name: 'Bonk',
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    pool: '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9',
    digits: 9,
    decimals: 5,
  },
  WIF: {
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    pool: 'D6NdKrKNQPmRZCCnG1GqXtF7MMoHB7qR6GU5TkG59Qz1',
    digits: 5,
    decimals: 6,
  },
}

export type Ticker = keyof typeof assets
export type Currency = Ticker | 'USD'
export const symbols = keys(assets)
// Wrapped markets are named "Bitcoin · Portal WBTC".
export const assetName = (symbol: Ticker) => assets[symbol].name.split(' · ')[0]
export const marketPath = (symbol: Ticker) => '/markets/' + symbol.toLowerCase()
export function isTicker(value: unknown): value is Ticker {
  return hasKey(assets, value)
}

export const maxUnits = 18446744073709551615n
// Parse decimal text directly. Never round a spend up to the next base unit.
export function baseUnits(input: string, decimals: number) {
  const text = input.trim()
  if (!/^\d*\.?\d+$/.test(text) || text.length > 40) throw Error('Enter a valid amount')
  const [whole, fraction = ''] = text.split('.')
  if (fraction.length > decimals) throw Error('Use up to ' + decimals + ' decimal places')
  const amount = BigInt(whole + fraction.padEnd(decimals, '0'))
  if (amount <= 0n || amount > maxUnits) throw Error('Amount outside the supported range')
  return String(amount)
}

// The typed price and the displayed order must agree, even for sub-cent assets.
export function checkPricePrecision(symbol: Ticker, target: number, text?: string) {
  const digits = assets[symbol].digits
  if (!Number.isSafeInteger(Math.round(target * 10 ** digits))) throw Error('Target price is too large.')
  const displayed = target.toFixed(digits)
  if (
    Number(displayed) !== target ||
    (text !== undefined && baseUnits(text, digits) !== baseUnits(displayed, digits))
  )
    throw Error('Use up to ' + digits + ' decimal places.')
}

export function dollarCents(input: string) {
  const cents = BigInt(baseUnits(input, 2))
  const value = Number(cents)
  if (!Number.isSafeInteger(value) || Math.round((value / 100) * 100) !== value)
    throw Error('Amount outside the supported range')
  return cents
}

export const validUnits = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= maxUnits
