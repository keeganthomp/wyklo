// Add a market: npm run market -- TICKER MINT
// Reads the chain through a public node, or through Helius if HELIUS_API_KEY is set.
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { createSolanaRpc, isAddress, address } from '@solana/kit'
import { readPool } from '../server/market/pools.ts'
import { rpcUrl } from '../worker/env.ts'
import { assets, isTicker } from '../src/market/assets.ts'

const file = 'src/market/assets.ts'
const minLiquidity = 50000
const maxDifference = 0.003

interface Listing {
  attributes: { address: string; name: string; reserve_in_usd: string }
  relationships: { dex: { data: { id: string } } }
}
async function get<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw Error(new URL(url).hostname + ' returned HTTP ' + response.status)
  return response.json()
}

const [ticker, mint] = process.argv.slice(2)
if (!/^[A-Z][A-Z0-9]{1,9}$/.test(ticker ?? '') || !isAddress(mint ?? ''))
  throw Error('Usage: npm run market -- TICKER MINT')
if (isTicker(ticker) || Object.values(assets).some((a) => a.mint === mint))
  throw Error('That market is already listed.')

const token = 'https://api.geckoterminal.com/api/v2/networks/solana/tokens/' + mint
const readPrices = () =>
  get<Record<string, { usdPrice: number; decimals: number }>>(
    'https://api.jup.ag/price/v3?ids=' + mint + ',' + assets.SOL.mint,
  )
const [prices, info, listings] = await Promise.all([
  readPrices(),
  get<{ data: { attributes: { name: string } } }>(token),
  get<{ data: Listing[] }>(token + '/pools?sort=h24_volume_usd_desc'),
])
if (!prices[mint]) throw Error('Jupiter has no price for this token.')
const { decimals, usdPrice } = prices[mint]

const rpc = createSolanaRpc(rpcUrl(process.env.HELIUS_API_KEY))
async function read(pool: string) {
  const { value } = await rpc.getAccountInfo(address(pool), { encoding: 'base64' }).send()
  if (!value) throw Error('Missing pool')
  return readPool({ mint, decimals }, value)
}
// Jupiter's price can trail the chain by seconds. Take the middle of three readings.
async function difference(pool: string) {
  const readings: number[] = []
  while (readings.length < 3) {
    if (readings.length) await wait(4000)
    const [{ rate, inSol }, reference] = await Promise.all([read(pool), readPrices()])
    const price = inSol ? rate * reference[assets.SOL.mint].usdPrice : rate
    readings.push(price / reference[mint].usdPrice - 1)
  }
  return readings.sort((a, b) => a - b)[1]
}

const deepest = listings.data
  .map(({ attributes, relationships }) => ({
    address: attributes.address,
    name: attributes.name,
    dex: relationships.dex.data.id,
    liquidity: Number(attributes.reserve_in_usd),
  }))
  .filter((p) => ['orca', 'raydium-clmm'].includes(p.dex) && p.liquidity >= minLiquidity)
  .sort((a, b) => b.liquidity - a.liquidity)
let pool: (typeof deepest)[number] | undefined
for (const candidate of deepest) {
  // Skip pools paired with anything other than USDC or SOL.
  if (await read(candidate.address).catch(() => undefined)) {
    pool = candidate
    break
  }
}
if (!pool)
  throw Error(`No Orca or Raydium concentrated pool against USDC or SOL holds $${minLiquidity}.`)
const gap = await difference(pool.address)
console.log(
  `${pool.name}: $${Math.round(pool.liquidity).toLocaleString('en-US')} deep, ` +
    `${(gap * 100).toFixed(2)}% from Jupiter's price`,
)
if (Math.abs(gap) > maxDifference)
  throw Error('That pool is too far from the market price. Try again later or skip this token.')

// About five significant figures, and never fewer than cents.
const digits = Math.max(2, 4 - Math.floor(Math.log10(usdPrice)))
const name = info.data.attributes.name.replace(/[^\p{L}\p{N} .&-]/gu, '').trim() || ticker
const entry = `  ${ticker}: {
    name: '${name}',
    mint: '${mint}',
    pool: '${pool.address}',
    digits: ${digits},
    decimals: ${decimals},
  },
`
const source = await readFile(file, 'utf8')
const end = source.indexOf('\n}\n', source.indexOf('export const assets = {')) + 1
await writeFile(file, source.slice(0, end) + entry + source.slice(end))
console.log(`Added ${ticker} to ${file}. Check the name, then run npm run check.`)
