// Trades a vault through the real Jupiter, on a local copy of mainnet. Needs the internet, so it is not part of
// `npm test`. It reads mainnet and never sends to it.
import assert from 'node:assert/strict'
import { after, before as setUp, test } from 'node:test'
import { AccountRole, address, getBase64Encoder, type AccountMeta } from '@solana/kit'
import { assets } from '../../../src/market/assets.ts'
import { Chain, DOLLAR, SOL_MARKET, TOKEN, USDC, type Market, type Vault } from './chain.ts'

const MAINNET = process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com'
const JUPITER = 'https://api.jup.ag/'
/** Pools that work from accounts on chain alone, which is all a copy of mainnet has. */
const EXCHANGES = ['Raydium CLMM', 'Whirlpool', 'Meteora DLMM']

const market = (mint: string, feed: string, exponent = -8): Market => ({
  mint,
  feed,
  exponent,
})
const MARKETS = {
  SOL: SOL_MARKET,
  BTC: market(assets.BTC.mint, 'c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33'),
  ETH: market(assets.ETH.mint, 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace'),
  JUP: market(assets.JUP.mint, '0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996'),
  RAY: market(assets.RAY.mint, '91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a'),
  BONK: market(
    assets.BONK.mint,
    '72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419',
    -10,
  ),
  PUMP: market(assets.PUMP.mint, '7a01fca212788bba7c5bf8c9efd576a8a722f070d2c17596ff7bb609b8d5c3b9'),
  NVDA: market(assets.NVDA.mint, '4244d07890e4610f46bbde67de8f43a4bf8b569eebe904f136b469f148503b7f'),
  SPY: market(assets.SPY.mint, '2817b78438c769357182c04346fddaad1178c82f4048828fe0997c3c64624e14'),
  // A token of STRC stands for well over one share, so reading its price wrong would fail the trade.
  STRC: market(assets.STRC.mint, '27c7bbc9755d847f7fc63620c2edcc6a91d2c0c67a28c7999907b59c505b3c17'),
  // Backpack makes its stocks a little differently from xStocks.
  SPCX: market(assets.SPCX.mint, '8a593d6edde7a3095213c88116d8840d01e93c2ddeb800bc891772eb8b93bb94'),
  WIF: market(assets.WIF.mint, '4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc'),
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

type Quote = { otherAmountThreshold: string }

async function trade(vault: Vault, side: 'buy' | 'sell', amount: number, dexes = EXCHANGES.join()) {
  const { mint } = vault.market
  const [from, to] = side === 'buy' ? [USDC, address(mint)] : [address(mint), USDC]
  const [source, target] = side === 'buy' ? [vault.usdc, vault.token] : [vault.token, vault.usdc]
  const query = { inputMint: from, outputMint: to, amount, slippageBps: 100, maxAccounts: 40, dexes }
  const text = Object.entries(query).map(([key, value]) => [key, String(value)])
  const quoteResponse = await jupiter<Quote>(`swap/v1/quote?${new URLSearchParams(text)}`)
  const { swapInstruction } = await jupiter<{ swapInstruction: JupiterInstruction }>(
    'swap/v1/swap-instructions',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteResponse,
        userPublicKey: vault.trader.address,
        destinationTokenAccount: target,
        wrapAndUnwrapSol: false,
        // Jupiter holds the tokens on the way, so the vault needs no account for the ones in between.
        useSharedAccounts: true,
      }),
    },
  )
  // Jupiter expects to spend from the trading key's own account. The key may spend from the vault's instead.
  const own = chain.surfnet.getAta(
    vault.trader.address,
    from,
    side === 'buy' ? TOKEN : vault.tokenProgram,
  )
  const route = swapInstruction.accounts.map(({ pubkey, isWritable }): AccountMeta => ({
    address: pubkey === own ? source : address(pubkey),
    role: isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
  }))
  const minimum = Number(quoteResponse.otherAmountThreshold)
  const data = getBase64Encoder().encode(swapInstruction.data)
  chain.syncClock()
  // Jupiter's price is for a share, so the vault has to work out what a stock's token is worth.
  chain.publishPrices(vault.market, prices[mint]!.usdPrice)
  const instruction = chain.swap(vault, side, amount, minimum, route, data)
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
  const sold = bought / 2n
  await trade(vault, 'sell', Number(sold), dex)
  // The owner can always take out what is left, whatever the token's issuer built into it.
  assert.equal(await chain.tokens(await chain.withdraw(vault)), bought - sold)
  assert.equal(await chain.balance(vault.token), 0n)
}

for (const dex of EXCHANGES) test(`trades SOL through ${dex}`, () => roundTrip(SOL_MARKET, dex))

test('knows only markets in the app', () => {
  for (const symbol of Object.keys(MARKETS)) assert.ok(symbol in assets, symbol)
})
for (const [symbol, listed] of Object.entries(MARKETS))
  test(`buys and sells ${symbol}`, () => roundTrip(listed))
