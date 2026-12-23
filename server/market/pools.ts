import { address, getAddressDecoder, type Address } from '@solana/kit'
import { assets, symbols, usdc, type Ticker } from '../../src/market/assets.ts'

// Both programs store the current price as the square root of the ratio
// between the two tokens, in Q64.64, at a fixed place in the account.
const layouts = {
  orca: { program: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', mints: [101, 181], root: 65 },
  raydium: { program: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', mints: [73, 105], root: 253 },
} as const

interface Pool {
  address: Address
  layout: keyof typeof layouts
}

// The deepest, busiest pool against USDC or SOL for each asset.
const pools: Record<Ticker, Pool> = {
  SOL: { address: address('Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE'), layout: 'orca' },
  BTC: { address: address('B5EwJVDuAauzUEEdwvbuXzbFFgEYnUqqS37TUM1c4PQA'), layout: 'orca' },
  ETH: { address: address('HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF'), layout: 'orca' },
  JUP: { address: address('C1MgLojNLWBKADvu9BHdtgzz1oZX4dZ5zGdGcgvvW8Wz'), layout: 'orca' },
  RAY: { address: address('2AXXcN6oN9bBT5owwmTH53C7QHUXvhLeu718Kqt8rvY2'), layout: 'raydium' },
  BONK: { address: address('5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9'), layout: 'orca' },
  WIF: { address: address('D6NdKrKNQPmRZCCnG1GqXtF7MMoHB7qR6GU5TkG59Qz1'), layout: 'orca' },
}
export const poolAddresses = symbols.map((s) => pools[s].address)

interface PoolAccount {
  owner: string
  data: readonly [string, 'base64']
}
const mintAt = getAddressDecoder()

function readPool(symbol: Ticker, { owner, data }: PoolAccount) {
  const { program, mints, root } = layouts[pools[symbol].layout]
  const bytes = Buffer.from(data[0], 'base64')
  if (owner !== program || bytes.length < root + 16) throw Error('Unexpected pool for ' + symbol)
  const [first, second] = mints.map((at) => mintAt.decode(bytes, at) as string)
  const { mint, decimals } = assets[symbol]
  const quote = first === mint ? second : first
  if ((first !== mint && second !== mint) || (quote !== usdc && quote !== assets.SOL.mint))
    throw Error('Unexpected pool for ' + symbol)
  const sqrt =
    (Number(bytes.readBigUInt64LE(root + 8)) * 2 ** 64 + Number(bytes.readBigUInt64LE(root))) / 2 ** 64
  const ratio = first === mint ? sqrt ** 2 : 1 / sqrt ** 2
  const rate = ratio * 10 ** (decimals - (quote === usdc ? 6 : assets.SOL.decimals))
  if (!(rate > 0 && Number.isFinite(rate))) throw Error('Invalid price for ' + symbol)
  return { rate, inSol: quote !== usdc }
}

// Turn pool updates into dollar prices. USDC counts as a dollar, as it does in a fill.
export function priceBoard(on: (symbol: Ticker, usd: number) => void) {
  const rates = new Map<Ticker, ReturnType<typeof readPool> & { slot: bigint }>()
  function publish(symbol: Ticker) {
    const own = rates.get(symbol)
    const sol = rates.get('SOL')
    if (!own || (own.inSol && !sol)) return
    on(symbol, own.inSol ? own.rate * sol!.rate : own.rate)
  }
  return (symbol: Ticker, slot: bigint, account: PoolAccount) => {
    const last = rates.get(symbol)
    if (last && slot < last.slot) return
    const next = readPool(symbol, account)
    rates.set(symbol, { ...next, slot })
    if (last?.rate === next.rate) return
    publish(symbol)
    if (symbol === 'SOL') for (const [s, { inSol }] of rates) if (inSol) publish(s)
  }
}
