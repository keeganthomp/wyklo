import { address, getAddressDecoder } from '@solana/kit'
import { assets, symbols, usdc, type Ticker } from '../../src/market/assets.ts'

// Where each supported program keeps its two tokens and its current price, stored
// as the square root of their ratio in Q64.64.
const layouts = new Map([
  // Orca Whirlpools
  ['whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', { mints: [101, 181], root: 65 }],
  // Raydium concentrated liquidity
  ['CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', { mints: [73, 105], root: 253 }],
])
export const poolAddresses = symbols.map((s) => address(assets[s].pool))

interface Token {
  mint: string
  decimals: number
}
interface PoolAccount {
  owner: string
  data: readonly [string, 'base64']
}
const mintAt = getAddressDecoder()

// The price of one token in the pool's other token, which must be USDC or SOL.
export function readPool({ mint, decimals }: Token, { owner, data }: PoolAccount) {
  const layout = layouts.get(owner)
  if (!layout) throw Error('Unsupported pool program ' + owner)
  const { mints, root } = layout
  const bytes = Buffer.from(data[0], 'base64')
  const [first, second] = mints.map((at) => mintAt.decode(bytes, at) as string)
  const quote = first === mint ? second : first
  if ((first !== mint && second !== mint) || (quote !== usdc && quote !== assets.SOL.mint))
    throw Error('The pool does not trade ' + mint + ' against USDC or SOL')
  const sqrt =
    (Number(bytes.readBigUInt64LE(root + 8)) * 2 ** 64 + Number(bytes.readBigUInt64LE(root))) / 2 ** 64
  const ratio = first === mint ? sqrt ** 2 : 1 / sqrt ** 2
  const rate = ratio * 10 ** (decimals - (quote === usdc ? 6 : assets.SOL.decimals))
  if (!(rate > 0 && Number.isFinite(rate))) throw Error('Invalid price for ' + mint)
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
    const next = readPool(assets[symbol], account)
    rates.set(symbol, { ...next, slot })
    if (last?.rate === next.rate) return
    publish(symbol)
    if (symbol === 'SOL') for (const [s, { inSol }] of rates) if (inSol) publish(s)
  }
}
