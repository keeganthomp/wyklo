// Trades a vault through the real Jupiter, on a local copy of mainnet. Needs the internet, so it is not part of
// `npm test`. It reads mainnet and never sends to it.
import assert from 'node:assert/strict'
import { after, before as setUp, test } from 'node:test'
import { AccountRole, address, getBase64Encoder, type AccountMeta } from '@solana/kit'
import { assets } from '../../../src/market/assets.ts'
import { Chain, DOLLAR, SOL_MARKET, USDC, type Market, type Vault } from './chain.ts'

const MAINNET = process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com'
const JUPITER = 'https://api.jup.ag/'
/** Pools that work from accounts on chain alone, which is all a copy of mainnet has. */
const EXCHANGES = ['Raydium CLMM', 'Whirlpool', 'Meteora DLMM']

const market = (number: number, mint: string, feed: string, exponent = -8): Market => ({
  number,
  mint,
  feed,
  exponent,
})
const MARKETS = {
  SOL: SOL_MARKET,
  BTC: market(1, assets.BTC.mint, 'c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33'),
  ETH: market(2, assets.ETH.mint, 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace'),
  JUP: market(3, assets.JUP.mint, '0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996'),
  RAY: market(4, assets.RAY.mint, '91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a'),
  BONK: market(
    5,
    assets.BONK.mint,
    '72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419',
    -10,
  ),
  WIF: market(6, assets.WIF.mint, '4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc'),
}

let chain: Chain
let prices: Record<string, { usdPrice: number }>

setUp(async () => {
  const ids = Object.values(MARKETS).map(({ mint }) => mint)
  prices = await jupiter(`price/v3?ids=${ids}`)
  chain = await Chain.start(MAINNET)
})
after(() => chain?.surfnet.stop())

type JupiterInstruction = {
  data: string
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
}

async function jupiter<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(JUPITER + path, init)
  if (!response.ok) throw new Error(`Jupiter ${response.status}: ${await response.text()}`)
  return response.json() as Promise<T>
}

type Quote = { otherAmountThreshold: string; routePlan: { swapInfo: { outputMint: string } }[] }

function quote(query: Record<string, string | number | boolean>) {
  const text = Object.entries(query).map(([key, value]) => [key, String(value)])
  return jupiter<Quote>(`swap/v1/quote?${new URLSearchParams(text)}`)
}

async function trade(vault: Vault, side: 'buy' | 'sell', amount: number, dexes = EXCHANGES.join()) {
  const { mint } = vault.market
  const [from, to] = side === 'buy' ? [USDC, mint] : [mint, USDC]
  const query = { inputMint: from, outputMint: to, amount, slippageBps: 100, maxAccounts: 40, dexes }
  let quoteResponse = await quote(query)
  // The swap authority needs an account for every token on the way. It has these, and nobody pays to add more.
  const held = [USDC, SOL_MARKET.mint, mint]
  if (quoteResponse.routePlan.some(({ swapInfo }) => !held.includes(swapInfo.outputMint)))
    quoteResponse = await quote({ ...query, onlyDirectRoutes: true })
  const { swapInstruction } = await jupiter<{ swapInstruction: JupiterInstruction }>(
    'swap/v1/swap-instructions',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteResponse,
        // Jupiter spends from the escrow and pays the vault directly.
        userPublicKey: vault.swapAuthority,
        destinationTokenAccount: side === 'buy' ? vault.token : vault.usdc,
        wrapAndUnwrapSol: false,
        useSharedAccounts: false,
      }),
    },
  )
  // The vault adds the swap authority's signature itself.
  const route = swapInstruction.accounts.map(({ pubkey, isWritable }): AccountMeta => ({
    address: address(pubkey),
    role: isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
  }))
  const minimum = Number(quoteResponse.otherAmountThreshold)
  const data = getBase64Encoder().encode(swapInstruction.data)
  chain.syncClock()
  chain.publishPrices(vault.market, prices[mint]!.usdPrice)
  const instruction = chain.swap(vault, side, amount, minimum, route, data)
  const target = side === 'buy' ? vault.token : vault.usdc
  const before = await chain.tokens(target)
  await chain.send([instruction], [vault.trader])
  const received = (await chain.tokens(target)) - before
  assert.ok(received >= BigInt(minimum), `received ${received}, wanted ${minimum}`)
  return received
}

async function roundTrip(market: Market, dex?: string) {
  chain.syncClock()
  const vault = await chain.openVault(market)
  const bought = await trade(vault, 'buy', 100 * DOLLAR, dex)
  await trade(vault, 'sell', Number(bought), dex)
}

for (const dex of EXCHANGES) test(`trades SOL through ${dex}`, () => roundTrip(SOL_MARKET, dex))

test('knows every market in the app', () => {
  assert.deepEqual(Object.keys(MARKETS), Object.keys(assets))
})
for (const [symbol, listed] of Object.entries(MARKETS))
  test(`buys and sells ${symbol}`, () => roundTrip(listed))
