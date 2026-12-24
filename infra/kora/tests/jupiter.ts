// Trades a vault through the real Jupiter, on a local copy of mainnet. Needs the internet, so it is not part of
// `npm test`. It reads mainnet and never sends to it.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { AccountRole, address, createSolanaRpc, getBase64Encoder, type AccountMeta } from '@solana/kit'
import { Chain, DOLLAR, SOL, USDC, type Vault } from './chain.ts'

const MAINNET = process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com'
const JUPITER = 'https://api.jup.ag/swap/v1/'
/** Pyth's own SOL and USDC price accounts on mainnet. */
const PRICES = [
  '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',
  'Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX',
]
/** Pools that work from accounts on chain alone, which is all a copy of mainnet has. */
const EXCHANGES = ['Raydium CLMM', 'Whirlpool', 'Meteora DLMM']

let chain: Chain
let vault: Vault
let prices: number[]

before(async () => {
  const mainnet = createSolanaRpc(MAINNET)
  prices = await Promise.all(
    PRICES.map(async (key) => {
      const { value } = await mainnet.getAccountInfo(address(key), { encoding: 'base64' }).send()
      return Number(Buffer.from(value!.data[0], 'base64').readBigInt64LE(73)) / 1e8
    }),
  )
  chain = await Chain.start(MAINNET)
  chain.publishPrices(...prices)
  vault = await chain.openVault()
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

async function trade(side: 'buy' | 'sell', amount: number, dexes: string) {
  const [from, to] = side === 'buy' ? [USDC, SOL] : [SOL, USDC]
  const query = new URLSearchParams({
    inputMint: from,
    outputMint: to,
    amount: `${amount}`,
    slippageBps: '100',
    maxAccounts: '40',
    dexes,
  })
  const quoteResponse = await jupiter<{ otherAmountThreshold: string }>(`quote?${query}`)
  const { swapInstruction } = await jupiter<{ swapInstruction: JupiterInstruction }>(
    'swap-instructions',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        quoteResponse,
        // Jupiter spends from the escrow and pays the vault directly.
        userPublicKey: vault.swapAuthority,
        destinationTokenAccount: side === 'buy' ? vault.sol : vault.usdc,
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
  chain.publishPrices(...prices)
  const instruction = chain.swap(vault, side, amount, minimum, route, data)
  const target = side === 'buy' ? vault.sol : vault.usdc
  const held = await chain.tokens(target)
  await chain.send([instruction], [vault.trader])
  const received = (await chain.tokens(target)) - held
  assert.ok(received >= BigInt(minimum), `received ${received}, wanted ${minimum}`)
  return received
}

for (const dex of EXCHANGES)
  test(`buys and sells SOL through ${dex}`, async () => {
    const bought = await trade('buy', 100 * DOLLAR, dex)
    await trade('sell', Number(bought), dex)
  })

test('trades through whatever Jupiter picks among them', async () => {
  await trade('buy', 200 * DOLLAR, EXCHANGES.join(','))
})
