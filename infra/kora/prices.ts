// Posts devnet's test prices. A vault refuses prices more than ten seconds old, so each trade needs new ones.
// They are real market prices from Jupiter, but nobody signs them, so this is only for fake money.
import { createHmac } from 'node:crypto'
import {
  createKeyPairSignerFromPrivateKeyBytes,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit'
import { assets, type Ticker } from '../../src/market/assets.ts'
import {
  createPriceAccount,
  markets,
  postPrice,
  PRICE_SIZE,
  usdcFeed,
} from '../../src/instant/program.ts'

/** How long everyone shares one post, in milliseconds. Leaves a trade several seconds to land. */
const SHARED_FOR = 2_500

export interface Posted {
  dollars: number
  /** When, in seconds since 1970 on this server's clock. */
  time: number
  /** The accounts that hold the token's price and USDC's. */
  accounts: readonly [Address, Address]
}

export interface Keeper {
  /** Pays to post. It holds nothing else. */
  payer: KeyPairSigner
  /** Where the price accounts' keys come from, so they stay the same after a restart. */
  seed: string
  rent: number
  exists: (account: Address) => Promise<boolean>
  /** Resolves once the transaction is confirmed. */
  send: (instructions: Instruction[], signers: KeyPairSigner[]) => Promise<void>
  dollars: (symbol: Ticker) => Promise<number>
}

/** Resolves with a price that is on chain and new. People who ask together share one post. */
export function priceKeeper({ payer, seed, rent, exists, send, dollars }: Keeper) {
  const account = (name: string) =>
    createKeyPairSignerFromPrivateKeyBytes(
      Uint8Array.from(createHmac('sha256', seed).update(name).digest()),
    )
  const ready = new Set<Address>()
  const latest = new Map<Ticker, { at: number; posted: Promise<Posted> }>()

  async function post(symbol: Ticker): Promise<Posted> {
    // Each market has its own USDC price account, so two markets never wait for one another.
    const [token, usdc, price] = await Promise.all([
      account(symbol),
      account(symbol + '/USDC'),
      dollars(symbol),
    ])
    const signers = [token, usdc]
    const missing = []
    for (const { address } of signers) {
      if (!ready.has(address) && !(await exists(address))) missing.push(address)
    }
    const now = Math.floor(Date.now() / 1000)
    await send(
      [
        ...missing.map((address) => createPriceAccount(payer.address, address, rent)),
        postPrice(token.address, markets[symbol], price, now),
        postPrice(usdc.address, usdcFeed, 1, now),
      ],
      [payer, ...signers],
    )
    for (const { address } of signers) ready.add(address)
    return { dollars: price, time: now, accounts: [token.address, usdc.address] }
  }

  return (symbol: Ticker) => {
    const last = latest.get(symbol)
    if (last && Date.now() - last.at < SHARED_FOR) return last.posted
    const posted = post(symbol)
    latest.set(symbol, { at: Date.now(), posted })
    // Let the next person try again at once.
    posted.catch(() => latest.delete(symbol))
    return posted
  }
}

/** What Jupiter says a token is worth, asked at most once a second for all of them. */
export function jupiterPrices() {
  const ids = Object.values(assets).map(({ mint }) => mint)
  let at = 0
  let prices: Promise<Record<string, { usdPrice: number }>>
  return async (symbol: Ticker) => {
    if (Date.now() - at > 1_000) {
      at = Date.now()
      prices = fetch(`https://api.jup.ag/price/v3?ids=${ids}`, {
        signal: AbortSignal.timeout(3_000),
      }).then((response) => {
        if (!response.ok) throw new Error(`Jupiter prices: ${response.status}`)
        return response.json() as Promise<Record<string, { usdPrice: number }>>
      })
      prices.catch(() => (at = 0))
    }
    const price = (await prices)[assets[symbol].mint]?.usdPrice
    if (!price) throw new Error(`No price for ${symbol}`)
    return price
  }
}
