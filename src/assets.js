export const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const assets = {
  SOL: {
    name: 'Solana',
    mint: 'So11111111111111111111111111111111111111112',
    digits: 3,
    decimals: 9,
  },
  BTC: {
    name: 'Bitcoin \u00b7 Portal WBTC',
    mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh',
    digits: 2,
    decimals: 8,
  },
  ETH: {
    name: 'Ethereum \u00b7 Portal ETH',
    mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs',
    digits: 2,
    decimals: 8,
  },
  JUP: {
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    digits: 5,
    decimals: 6,
  },
  RAY: {
    name: 'Raydium',
    mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
    digits: 4,
    decimals: 6,
  },
  JTO: {
    name: 'Jito',
    mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    digits: 5,
    decimals: 9,
  },
  PYTH: {
    name: 'Pyth Network',
    mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
    digits: 6,
    decimals: 6,
  },
  BONK: {
    name: 'Bonk',
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    digits: 9,
    decimals: 5,
  },
  WIF: {
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    digits: 5,
    decimals: 6,
  },
  HNT: {
    name: 'Helium',
    mint: 'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux',
    digits: 5,
    decimals: 8,
  },
}

export const maxUnits = 18446744073709551615n
// Parse decimal text directly. Never round a spend up to the next base unit.
export function baseUnits(input, decimals) {
  const text = input.trim()
  if (!/^\d*\.?\d+$/.test(text) || text.length > 40) throw Error('Enter a valid amount')
  const [whole, fraction = ''] = text.split('.')
  if (fraction.length > decimals) throw Error('Use up to ' + decimals + ' decimal places')
  const amount = BigInt(whole + fraction.padEnd(decimals, '0'))
  if (amount <= 0n || amount > maxUnits) throw Error('Amount outside the supported range')
  return String(amount)
}

export function dollarCents(input) {
  const cents = BigInt(baseUnits(input, 2))
  const value = Number(cents)
  if (!Number.isSafeInteger(value) || Math.round((value / 100) * 100) !== value)
    throw Error('Amount outside the supported range')
  return cents
}

export const validUnits = (value) =>
  typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= maxUnits

// Use the complete decimal quote, including exponent notation. Only the
// final integer division may truncate the number of input units.
function unitPrice(rate, decimals) {
  const [base, exponent = 0] = String(rate).split('e')
  const [whole, fraction = ''] = base.split('.')
  return [BigInt(whole + fraction), decimals + fraction.length - Number(exponent)]
}
// A paper holding may have finer precision than its on-chain representation.
export function holdingUnits(symbol, quantity) {
  const [coefficient, scale] = unitPrice(quantity, -assets[symbol].decimals)
  return String(scale > 0 ? coefficient / 10n ** BigInt(scale) : coefficient * 10n ** BigInt(-scale))
}
export function usdValue(units, rate, decimals) {
  if (!(rate > 0 && Number.isFinite(rate))) return NaN
  const [price, scale] = unitPrice(rate, decimals)
  return Number(BigInt(units) * price + 'e' + -scale)
}
export function spendUnits(cents, rate, decimals) {
  const [coefficient, scale] = unitPrice(rate, decimals - 2)
  const amount =
    (cents * 10n ** BigInt(Math.max(0, scale))) / (coefficient * 10n ** BigInt(Math.max(0, -scale)))
  if (!amount || amount > maxUnits) throw Error('Amount outside the supported range')
  return String(amount)
}
