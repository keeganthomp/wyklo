import { keys, hasKey } from '../shared/keys.ts'

export const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
interface Asset {
  name: string
  mint: string
  // Its live price comes from this Orca or Raydium concentrated pool, against USDC or SOL.
  pool: string
  // The decimals shown in prices.
  digits: number
  decimals: number
  stock?: true
  // The first day its chart shows, when the trades before it were too few to set a real price.
  since?: string
  // Made by Solana's newer token program. Only these can change how much one token counts for,
  // which is how a stock pays a dividend or splits.
  token2022?: true
  // No longer offered. Its price still runs, so anyone who holds it can sell.
  retired?: true
}
// Every market the app knows. Add one with `npm run market -- TICKER`.
const markets = {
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
  ZEC: {
    name: 'Zcash · OmniBridge ZEC',
    mint: 'A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS',
    pool: '2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C',
    digits: 2,
    decimals: 8,
  },
  HYPE: {
    name: 'Hyperliquid · Sunrise HYPE',
    mint: '98sMhvDwXj1RQi5c5Mndm3vPe9cBqPrbLaufMXFNMh5g',
    pool: '31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy',
    digits: 3,
    decimals: 9,
  },
  JUP: {
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    pool: 'C1MgLojNLWBKADvu9BHdtgzz1oZX4dZ5zGdGcgvvW8Wz',
    digits: 5,
    decimals: 6,
  },
  PUMP: {
    name: 'Pump.fun',
    mint: 'pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn',
    pool: '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5',
    digits: 7,
    decimals: 6,
    token2022: true,
  },
  RAY: {
    name: 'Raydium',
    mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
    pool: '2AXXcN6oN9bBT5owwmTH53C7QHUXvhLeu718Kqt8rvY2',
    digits: 4,
    decimals: 6,
  },
  NVDA: {
    name: 'NVIDIA · xStocks',
    mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
    pool: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  TSLA: {
    name: 'Tesla · xStocks',
    mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
    pool: '8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  SPY: {
    name: 'S&P 500 ETF · xStocks',
    mint: 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W',
    pool: '4pCZCVEiYyT4efNdXUdL2tJF8VGMgiMXrZWq6FiNXhRw',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  SPCX: {
    name: 'SpaceX · Backpack Securities',
    mint: 'SPCXxcqXj6e5dJDVNovHN8744zkbhM2bYudU45BimGb',
    pool: '4XhCWxdmoRrUX4Kde4RQ2bmWWgNLur5DQJn9Jzt8pN3e',
    digits: 2,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  ANT: {
    name: 'Anthropic · Backpack Securities',
    mint: 'ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe',
    pool: '4v6geaGFiFfQP9HbrxSLdwFKsda8V7jr99ADYq9NtJV1',
    digits: 2,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  AAPL: {
    name: 'Apple · xStocks',
    mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
    pool: 'Djdm88bGU5NLHvMEWCZqsbLGd28vL8KeS2mxejTnPzoW',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  GOOGL: {
    name: 'Alphabet · xStocks',
    mint: 'XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN',
    pool: 'GxgCVoHKS4yWz2DqYML2vgXDLVHCwGSy76MMjbKejnZk',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  META: {
    name: 'Meta · xStocks',
    mint: 'Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu',
    pool: '3L7KbPVaAQA4UTecaGQYsm6UCq5F3sZM9zAYkxqYt63j',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  MSFT: {
    name: 'Microsoft · xStocks',
    mint: 'XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX',
    pool: 'D6bRhQUcR9B7bPbbqgxpE17MjyUjBtr8hHQCcJoHrrv1',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  QQQ: {
    name: 'Nasdaq 100 ETF · xStocks',
    mint: 'Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ',
    pool: 'GMjGLWzvK75LPetrgAmdeXnvxc4fUuQPwJxeQqTDU1aG',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  MSTR: {
    name: 'Strategy · xStocks',
    mint: 'XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ',
    pool: '2ngTuP7xA581dqX9uJkGRqxmKuehY3k4SDfPebeoRG2J',
    digits: 3,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  COIN: {
    name: 'Coinbase · xStocks',
    mint: 'Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu',
    pool: 'A4D97SV1dfCffDo58FEJtZoYycqVTaGVZiDdLiZffDNK',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  CRCL: {
    name: 'Circle · xStocks',
    mint: 'XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1',
    pool: 'GYqHjuDzTiw7i52Xv1qohDE6eJr6eSZpsrBVikGZyaFV',
    digits: 3,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  MU: {
    name: 'Micron · Backpack Securities',
    mint: 'MUxEsUKSMACyw5fZf68wxf5FLnZVhtU9CwH8uNNGay1',
    pool: '6qfB2R9PaSFLshdUKceiQNEKTF7wHonLtChUpBdNjQrd',
    digits: 2,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  PLTR: {
    name: 'Palantir · xStocks',
    mint: 'XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4',
    pool: '29ih2LoBUjozC8Zi7wiWwHqYBwZ5er4FmpPfYykPiZJL',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  SKHY: {
    name: 'SK Hynix · Backpack Securities',
    mint: 'SKHYhSjuRWHgikq8eRKbtBbpABgJSkd7ytQV14i9EQ3',
    pool: '6eqxMn5wxwBfkA9pH5sfq94Bc3zZEWGrwLNSMrefUjaP',
    digits: 2,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  TTWO: {
    name: 'Take-Two · Backpack Securities',
    mint: 'TTWofwAge91oFhZs7kpQdyrVRkmevgM88xijGvQFbKo',
    pool: '6PTm7MkUmtsLU7w6dWrMHJAt8PnzoCgcZdKyTKEhUAPL',
    digits: 2,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  RBLX: {
    name: 'Roblox · Backpack Securities',
    mint: 'RBLXDGRD64AtRamHMFVcjqne3Ar7NLWtFtYNtsrf1cE',
    pool: '9uSc8XrFbKJBcFpcsNXaWJ4vu6YYDUVf8cQTsJJ8u5Wd',
    digits: 3,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  GME: {
    name: 'GameStop · xStocks',
    mint: 'Xsf9mBktVB9BSU5kf4nHxPq5hCBJ2j2ui3ecFGxPRGc',
    pool: 'hSQxf9L7Tpwf1PKjWWSbnew2vyTPpGrfWwNa4gq2n2x',
    digits: 3,
    decimals: 8,
    stock: true,
    since: '2026-08-10',
    token2022: true,
  },
  AMC: {
    name: 'AMC · Backpack Securities',
    mint: 'AMC1qwR9KhiyrQBRPrxnfo4JfMeMZqEBvt5tgTytNNoc',
    pool: 'Crq38vJWRE7tB4iABufAATTh6QUKaidQtMDueiJkGoX4',
    digits: 4,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  MCD: {
    name: 'McDonald’s · xStocks',
    mint: 'XsqE9cRRpzxcGKDXj1BJ7Xmg4GRhZoyY1KpmGSxAWT2',
    pool: '6C1qAWcBV6NARdhCwf39tnhVavNF2k4S7wDXGyixMjku',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  BOT: {
    name: 'RoboStrategy · Backpack Securities',
    mint: 'BoTx8y9ynfdxf5ZjWtCoBVkff52qKA82ysaLU8ZM6d8T',
    pool: 'cPK91ascbHz3pXHVqLbhBbbQs3ztMvu1681w5EfoGyP',
    digits: 3,
    decimals: 6,
    stock: true,
    token2022: true,
  },
  STRC: {
    name: 'Strategy STRC Preferred · xStocks',
    mint: 'Xs78JED6PFZxWc2wCEPspZW9kL3Se5J7L5TChKgsidH',
    pool: 'DU9dgBU6Yh2JjsYcjtRY21G14dhQxn6Xm5PT949Sa4tA',
    digits: 3,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  GLD: {
    name: 'Gold ETF · xStocks',
    mint: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
    pool: '5tGLudhm9pHtqbtfymvdarbD59AyMyYimXXwbFfzETV9',
    digits: 2,
    decimals: 8,
    stock: true,
    token2022: true,
  },
  BONK: {
    name: 'Bonk',
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    pool: '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9',
    digits: 9,
    decimals: 5,
    retired: true,
  },
  WIF: {
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    pool: 'D6NdKrKNQPmRZCCnG1GqXtF7MMoHB7qR6GU5TkG59Qz1',
    digits: 5,
    decimals: 6,
    retired: true,
  },
} satisfies Record<string, Asset>

export type Ticker = keyof typeof markets
export const assets: Record<Ticker, Asset> = markets
export type Currency = Ticker | 'USD'
export const symbols = keys(assets)
export const listed = symbols.filter((s) => !assets[s].retired)
// A token that stands for something else says who issues it: "Bitcoin · Portal WBTC" or "NVIDIA · xStocks".
// Real money trades crypto only. Stock tokens aren't offered everywhere, and the newer token program
// needs its own handling.
export const tradable = (symbol: Ticker) => !assets[symbol].stock && !assets[symbol].token2022
export const nameParts = (symbol: Ticker) => assets[symbol].name.split(' · ')
export const assetName = (symbol: Ticker) => nameParts(symbol)[0]
// What sets this price apart from the asset its ticker names: "Portal WBTC" or "xStocks · Paper only".
// Without Live there is nothing for Paper to be told apart from.
export const priceNote = (symbol: Ticker, live: boolean) =>
  [...nameParts(symbol).slice(1), ...(live && !tradable(symbol) ? ['Paper only'] : [])].join(' · ')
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
