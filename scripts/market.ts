// Add markets: npm run market -- NVDA TSLA
// Picks the most traded verified token for each ticker. To choose one yourself, put its
// address after the ticker. Reads the chain through a public node, or through Helius if
// HELIUS_API_KEY is set.
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { createSolanaRpc, isAddress, address } from '@solana/kit'
import { readPool } from '../server/market/pools.ts'
import { readScale, sharesIn, transferFee } from '../server/market/shares.ts'
import { rpcUrl } from '../worker/env.ts'
import { assets, isTicker, usdc } from '../src/market/assets.ts'

const file = 'src/market/assets.ts'
// Only list what people really trade.
const minVolume = 100000
const minTraders = 100
// Buying this many dollars in one pool may not move its price by more than this.
const testDollars = 1000
const maxImpact = 0.01
const maxDifference = 0.003
const token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'

interface Token {
  id: string
  name: string
  symbol: string
  decimals: number
  usdPrice: number
  isVerified?: boolean
  tags?: string[]
  tokenProgram: string
  stats24h?: { buyVolume?: number; sellVolume?: number; numTraders?: number }
}
interface Route {
  priceImpactPct: string
  routePlan: { swapInfo: { ammKey: string } }[]
}

// Without a key, Jupiter answers about one request a second.
async function jupiter<T>(
  path: string,
  params: Record<string, string>,
  tries = 5,
): Promise<T | undefined> {
  await wait(1100)
  const response = await fetch(`https://api.jup.ag/${path}?${new URLSearchParams(params)}`, {
    signal: AbortSignal.timeout(10000),
  })
  if (response.status === 429 && tries) {
    await wait(5000)
    return jupiter(path, params, tries - 1)
  }
  // A quote without a route is a 400.
  if (response.status === 400) return
  if (!response.ok) throw Error('Jupiter returned HTTP ' + response.status)
  return response.json() as Promise<T>
}

const volume = ({ stats24h: s }: Token) => (s?.buyVolume ?? 0) + (s?.sellVolume ?? 0)
const isStock = (token: Token) => !!token.tags?.includes('stocks')
async function find(ticker: string, mint?: string) {
  const found = (await jupiter<Token[]>('tokens/v2/search', { query: mint ?? ticker })) ?? []
  const matches = found.filter((token) =>
    mint
      ? token.id === mint
      : token.isVerified &&
        (token.symbol.toUpperCase() === ticker || (isStock(token) && token.symbol === ticker + 'x')),
  )
  const [token] = matches.sort((a, b) => volume(b) - volume(a))
  if (!token) throw Error('No verified token has this ticker. Put its address after it.')
  const traders = token.stats24h?.numTraders ?? 0
  if (volume(token) < minVolume || traders < minTraders)
    throw Error(`Too quiet: $${Math.round(volume(token))} from ${traders} traders in a day.`)
  return token
}

const rpc = createSolanaRpc(rpcUrl(process.env.HELIUS_API_KEY))
async function account(key: string) {
  const { value } = await rpc.getAccountInfo(address(key), { encoding: 'base64' }).send()
  if (!value) throw Error('Missing account ' + key)
  return value
}

// The pool that a real order would use, and how far that order moves it.
async function deepestPool(token: Token, solPrice: number) {
  const pools: { address: string; impact: number }[] = []
  for (const [inputMint, price, decimals] of [
    [usdc, 1, 6],
    [assets.SOL.mint, solPrice, assets.SOL.decimals],
  ] as const) {
    const route = await jupiter<Route>('swap/v1/quote', {
      inputMint,
      outputMint: token.id,
      amount: String(Math.round((testDollars / price) * 10 ** decimals)),
      onlyDirectRoutes: 'true',
      dexes: 'Whirlpool,Raydium CLMM',
    })
    if (route)
      pools.push({
        address: route.routePlan[0].swapInfo.ammKey,
        impact: Math.abs(Number(route.priceImpactPct)),
      })
  }
  const [pool] = pools.sort((a, b) => a.impact - b.impact)
  if (!pool) throw Error('No Orca or Raydium concentrated pool against USDC or SOL.')
  if (pool.impact > maxImpact)
    throw Error(
      `Too thin: a $${testDollars} order moves its best pool ${(pool.impact * 100).toFixed(2)}%.`,
    )
  return pool
}

const readPrices = (mint: string) =>
  jupiter<Record<string, { usdPrice: number }>>('price/v3', { ids: mint + ',' + assets.SOL.mint })

async function entryFor(ticker: string, mint?: string) {
  if (isTicker(ticker) || Object.values(assets).some((a) => a.mint === mint))
    throw Error('Already listed.')
  const token = await find(ticker, mint)
  const { id, decimals } = token
  if (Object.values(assets).some((a) => a.mint === id))
    throw Error('Already listed under another ticker.')
  const newer = token.tokenProgram === token2022
  const data = Buffer.from((await account(id)).data[0], 'base64')
  if (newer && transferFee(data)) throw Error('Its issuer takes a fee from every transfer.')
  const shares = newer ? sharesIn(readScale(data)) : 1
  const sol = (await readPrices(id))?.[assets.SOL.mint].usdPrice
  if (!sol) throw Error('Jupiter has no price for SOL.')
  const pool = await deepestPool(token, sol)
  // Jupiter's price can trail the chain by seconds. Take the middle of three readings.
  const gaps: number[] = []
  while (gaps.length < 3) {
    const [{ rate, inSol }, prices] = await Promise.all([
      account(pool.address).then((value) => readPool({ mint: id, decimals }, value)),
      readPrices(id),
    ])
    if (!prices?.[id]) throw Error('Jupiter has no price for this token.')
    const price = (inSol ? rate * prices[assets.SOL.mint].usdPrice : rate) / shares
    gaps.push(price / prices[id].usdPrice - 1)
  }
  const gap = gaps.sort((a, b) => a - b)[1]
  if (Math.abs(gap) > maxDifference)
    throw Error(`Its pool is ${(gap * 100).toFixed(2)}% from the market price. Try again later.`)
  // Say who issues a stock: "NVIDIA · xStocks".
  const name = token.name
    .replace(/ xStock$/, ' · xStocks')
    .replace(/ - Backpack Securities$/, ' · Backpack Securities')
    .replaceAll("'", '’')
    .replace(/[^\p{L}\p{N} .&·’-]/gu, '')
    .trim()
  // About five significant figures, and never fewer than cents.
  const digits = Math.max(2, 4 - Math.floor(Math.log10(token.usdPrice)))
  console.log(
    `${ticker}: ${name}, $${Math.round(volume(token)).toLocaleString('en-US')} a day, ` +
      `$${testDollars} moves it ${(pool.impact * 100).toFixed(2)}%, ` +
      `${(gap * 100).toFixed(2)}% from the market price\n  ${id}`,
  )
  const flags = (isStock(token) ? '    stock: true,\n' : '') + (newer ? '    token2022: true,\n' : '')
  return `  ${ticker}: {
    name: '${name || ticker}',
    mint: '${id}',
    pool: '${pool.address}',
    digits: ${digits},
    decimals: ${decimals},
${flags}  },
`
}

const requests: [ticker: string, mint?: string][] = []
for (const word of process.argv.slice(2)) {
  const last = requests.at(-1)
  if (/^[A-Z][A-Z0-9]{0,9}$/.test(word)) requests.push([word])
  else if (isAddress(word) && last?.length === 1) last.push(word)
  else throw Error('Usage: npm run market -- TICKER [MINT] [TICKER [MINT]]...')
}
if (!requests.length) throw Error('Usage: npm run market -- TICKER [MINT] [TICKER [MINT]]...')
let added = ''
for (const [ticker, mint] of requests) {
  try {
    added += await entryFor(ticker, mint)
  } catch (error) {
    process.exitCode = 1
    console.error(`${ticker}: skipped. ${error instanceof Error ? error.message : error}`)
  }
}
if (added) {
  const source = await readFile(file, 'utf8')
  const end = source.indexOf('\n} satisfies ') + 1
  await writeFile(file, source.slice(0, end) + added + source.slice(end))
  console.log(`Saved to ${file}. Check the names, then run npm run check.`)
}
