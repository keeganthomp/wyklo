// Posts devnet's test prices. A vault refuses prices more than ten seconds old, so each trade needs new ones.
// They are real market prices from Jupiter, but nobody signs them, so this is only for fake money.
import { createHmac } from 'node:crypto'
import {
  AccountRole,
  address,
  createKeyPairSignerFromPrivateKeyBytes,
  getAddressEncoder,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from '@solana/kit'
import { assets, type Ticker } from '../../src/market/assets.ts'
import { devnet, markets } from '../../src/instant/program.ts'
import { keys } from '../../src/shared/keys.ts'

// How long everyone shares one post, in milliseconds. Leaves a trade several seconds to land.
const sharedFor = 2500

export interface Posted {
  dollars: number
  // When, in seconds since 1970 on this server's clock.
  time: number
  // The accounts that hold the token's price and USDC's.
  accounts: readonly [Address, Address]
}

export interface Keeper {
  // Pays to post. It holds nothing else.
  payer: KeyPairSigner
  // Where the price accounts' keys come from, so they stay the same after a restart.
  seed: string
  rent: number
  exists: (account: Address) => Promise<boolean>
  // Resolves once the transaction is confirmed.
  send: (instructions: Instruction[], signers: KeyPairSigner[]) => Promise<void>
  dollars: (symbol: Ticker) => Promise<number>
}

// Resolves with a price that is on chain and new. People who ask together share one post.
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
        postPrice(token.address, markets[symbol]!, price, now),
        postPrice(usdc.address, usdcFeed, 1, now),
      ],
      [payer, ...signers],
    )
    for (const { address } of signers) ready.add(address)
    return { dollars: price, time: now, accounts: [token.address, usdc.address] }
  }

  return (symbol: Ticker) => {
    const last = latest.get(symbol)
    if (last && Date.now() - last.at < sharedFor) return last.posted
    const posted = post(symbol)
    latest.set(symbol, { at: Date.now(), posted })
    // Let the next person try again at once.
    posted.catch(() => latest.delete(symbol))
    return posted
  }
}

// What Jupiter says a token is worth. All tokens share one request, sent at most every two seconds. When Jupiter
// turns one away, the last answer stands in for a little while, which is fine for fake money.
export function jupiterPrices() {
  const ids = keys(markets).map((symbol) => assets[symbol].mint)
  let asked = 0
  let answered = 0
  let prices: Record<string, { usdPrice: number }> = {}
  let asking: Promise<void>
  async function ask() {
    const response = await fetch(`https://api.jup.ag/price/v3?ids=${ids}`, {
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) throw new Error(`Jupiter prices: ${response.status}`)
    prices = (await response.json()) as typeof prices
    answered = Date.now()
  }
  return async (symbol: Ticker) => {
    if (Date.now() - asked > 2000) {
      asked = Date.now()
      asking = ask()
    }
    await asking.catch((error) => {
      if (Date.now() - answered > 30000) throw error
    })
    const price = prices[assets[symbol].mint]?.usdPrice
    if (!price) throw new Error(`No price for ${symbol}`)
    return price
  }
}

const systemProgram = address('11111111111111111111111111111111')
// Pyth's feed for USDC, so a trade is still valued correctly if it loses its peg.
const usdcFeed = {
  feed: 'eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a',
  exponent: -8,
}
// The size of Pyth's price accounts, whose layout these copy.
export const priceSize = 134

// Post to an account that devnet's price program owns. The account signs.
function postPrice(
  account: Address,
  { feed, exponent }: { feed: string; exponent: number },
  dollars: number,
  time: number,
): Instruction {
  const data = Buffer.alloc(priceSize)
  data.set([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd])
  data[40] = 1
  data.write(feed, 41, 'hex')
  data.writeBigInt64LE(BigInt(Math.round(dollars * 10 ** -exponent)), 73)
  data.writeInt32LE(exponent, 89)
  data.writeBigInt64LE(BigInt(time), 93)
  return {
    programAddress: devnet.prices,
    accounts: [{ address: account, role: AccountRole.WRITABLE_SIGNER }],
    data,
  }
}

// Create an account for `postPrice`. Both sign.
function createPriceAccount(payer: Address, account: Address, lamports: number): Instruction {
  const data = Buffer.alloc(52)
  data.writeBigUInt64LE(BigInt(lamports), 4)
  data.writeBigUInt64LE(BigInt(priceSize), 12)
  data.set(getAddressEncoder().encode(devnet.prices), 20)
  const accounts = [payer, account].map((key) => ({ address: key, role: AccountRole.WRITABLE_SIGNER }))
  return { programAddress: systemProgram, accounts, data }
}
