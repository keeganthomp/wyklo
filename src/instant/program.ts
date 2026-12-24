// How to talk to the vault in programs/vault: its addresses, instructions and stored state.
import {
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
} from '@solana/addresses'
import { AccountRole, type AccountMeta, type Instruction } from '@solana/instructions'
import type { Ticker } from '../market/assets.ts'

const SYSTEM = address('11111111111111111111111111111111')
const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ASSOCIATED = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const INSTRUCTIONS = address('Sysvar1nstructions1111111111111111111111111')

/** Where devnet keeps everything, from programs/vault/networks/devnet. */
export const devnet = {
  program: address('3sLdSRvyMWeBqiHGeMBwWePsG7mDEmiUq4rkYFk499K6'),
  exchange: address('AgDeM1e913tgDZLpNSGnQ8vzeUp6G8xCu1wfFZsfsS8B'),
  prices: address('FBSTwLDErTURtkeCcDo3aQFk5jbkJVcAUcJva9vtC4ag'),
  usdc: address('EBcLL4YbCudRqWrLHSryZZnbSWF3WT2LGrBDB9QFXMYE'),
}

export interface Market {
  /** Its place in Vault/Markets.lean. */
  number: number
  mint: Address
  decimals: number
  feed: string
  /** The feed counts in units of 10^this dollars. */
  exponent: number
}

const listing = (
  number: number,
  mint: string,
  decimals: number,
  feed: string,
  exponent = -8,
): Market => ({
  number,
  mint: address(mint),
  decimals,
  feed,
  exponent,
})

export const markets: Record<Ticker, Market> = {
  SOL: listing(
    0,
    'APcLYvcrikF648kneSkNqQhhHzvxvPZ7bK9qhUba1noz',
    9,
    'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  ),
  BTC: listing(
    1,
    '6rESit1PNuvpoxiVT3bhV6vpyRA3akAKD3e1WCWoEDXt',
    8,
    'c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33',
  ),
  ETH: listing(
    2,
    '9LAxYE6P7mKK16h5rmvfbLu2H898CibqMd9r7X6NqE66',
    8,
    'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
  ),
  JUP: listing(
    3,
    '6UUENde6PComztWVYaL7wZBo9g8SwgHoiS7JwnsH7MBH',
    6,
    '0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996',
  ),
  RAY: listing(
    4,
    '4EDN5r3KJN7NrUz8NiXbkHXNLBpZMC1XfnCY3XEkTh7t',
    6,
    '91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a',
  ),
  BONK: listing(
    5,
    'GyekvKch64izy9NmmbnKdjX8FVwrMzA15Hc2Fo743CRJ',
    5,
    '72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419',
    -10,
  ),
  WIF: listing(
    6,
    'Gmma7zWKYngQLMvG1virwvMCyPh33Ub7CK5sEvKwZSAY',
    6,
    '4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc',
  ),
}
/** USDC has a feed of its own, so a trade is still valued correctly if it loses its peg. */
export const usdcFeed = {
  feed: 'eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a',
  exponent: -8,
}

const read = (key: Address): AccountMeta => ({ address: key, role: AccountRole.READONLY })
const write = (key: Address): AccountMeta => ({ address: key, role: AccountRole.WRITABLE })
const signs = (key: Address): AccountMeta => ({ address: key, role: AccountRole.READONLY_SIGNER })
const pays = (key: Address): AccountMeta => ({ address: key, role: AccountRole.WRITABLE_SIGNER })

const encode = getAddressEncoder().encode
const u64 = (value: number | bigint) => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true)
  return bytes
}
const join = (...parts: ArrayLike<number>[]) =>
  Uint8Array.from(parts.flatMap((part) => Array.from(part)))
const hex = (text: string) => Uint8Array.from(text.match(/../g)!, (byte) => parseInt(byte, 16))

/** The standard token account of `owner` for `mint`, and its bump. */
export const tokenAccount = (owner: Address, mint: Address) =>
  getProgramDerivedAddress({
    programAddress: ASSOCIATED,
    seeds: [encode(owner), encode(TOKEN), encode(mint)],
  })

export type Addresses = Awaited<ReturnType<typeof addresses>>

/** Everything that follows from the owner's address. */
export async function addresses(owner: Address) {
  const derive = (tag: string, key: Address) =>
    getProgramDerivedAddress({ programAddress: devnet.program, seeds: [tag, encode(key)] })
  const vault = await derive('vlt:', owner)
  const swapAuthority = await derive('swp:', vault[0])
  return {
    owner,
    vault: vault[0],
    swapAuthority: swapAuthority[0],
    bumps: [vault[1], swapAuthority[1]] as const,
  }
}

export const VAULT_SIZE = 320
/** Rent for a vault's own account, in lamports. It stays there while the vault exists. */
export const vaultRent = (lamportsPerByte = 6_960) => (128 + VAULT_SIZE) * lamportsPerByte

/** Who can trade a vault and until when, in milliseconds. Undefined if this is not a vault. */
export function readVault(data: Uint8Array) {
  if (data.length !== VAULT_SIZE) return
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    tradingKey: getAddressDecoder().decode(data, 40),
    until: Number(view.getBigUint64(72, true)) * 1000,
  }
}

/** Create `owner`'s token account for `mint`, unless it exists. */
export async function openTokenAccount(
  payer: Address,
  owner: Address,
  mint: Address,
): Promise<Instruction> {
  const [account] = await tokenAccount(owner, mint)
  return {
    programAddress: ASSOCIATED,
    accounts: [pays(payer), write(account), read(owner), read(mint), read(SYSTEM), read(TOKEN)],
    data: Uint8Array.of(1),
  }
}

export const sendSol = (from: Address, to: Address, lamports: number): Instruction => ({
  programAddress: SYSTEM,
  accounts: [pays(from), write(to)],
  data: join([2, 0, 0, 0], u64(lamports)),
})

export async function sendTokens(owner: Address, to: Address, mint: Address, amount: bigint) {
  const [[from], [into]] = await Promise.all([tokenAccount(owner, mint), tokenAccount(to, mint)])
  return {
    programAddress: TOKEN,
    accounts: [write(from), write(into), signs(owner)],
    data: join([3], u64(amount)),
  } satisfies Instruction
}

/** Open a vault. Its address must already hold `vaultRent`. */
export const create = (at: Addresses): Instruction => ({
  programAddress: devnet.program,
  accounts: [signs(at.owner), write(at.vault), read(at.swapAuthority), read(SYSTEM)],
  data: Uint8Array.of(0, ...at.bumps),
})

export interface Limits {
  /** Millionths of a USDC, and how much of each comes back every second. */
  loss: number
  lossPerSecond: number
  volume: number
  volumePerSecond: number
}

/** Let `key` trade until `expiresAt`, in seconds. */
export const approve = (
  at: Addresses,
  key: Address,
  expiresAt: number,
  limits: Limits,
): Instruction => ({
  programAddress: devnet.program,
  accounts: [signs(at.owner), write(at.vault), read(INSTRUCTIONS)],
  data: join(
    [1],
    encode(key),
    ...[expiresAt, limits.loss, limits.lossPerSecond, limits.volume, limits.volumePerSecond].map(u64),
  ),
})

/** Turn trading off. The trading key or the owner can sign. */
export const revoke = (at: Addresses, signer: Address): Instruction => ({
  programAddress: devnet.program,
  accounts: [signs(signer), write(at.vault)],
  data: Uint8Array.of(2),
})

/** Send up to `amount` of a token to the owner's own account. */
export async function withdraw(at: Addresses, mint: Address, amount: bigint): Promise<Instruction> {
  const [[source], [to]] = await Promise.all([
    tokenAccount(at.vault, mint),
    tokenAccount(at.owner, mint),
  ])
  return {
    programAddress: devnet.program,
    accounts: [
      signs(at.owner),
      read(at.vault),
      write(source),
      read(mint),
      write(to),
      read(TOKEN),
      read(INSTRUCTIONS),
    ],
    data: join([3], u64(amount)),
  }
}

export interface Trade {
  market: Market
  buy: boolean
  /** What the vault gives up and what it must get, in each token's smallest unit. */
  spend: bigint
  receive: bigint
  /** The price accounts for the token and for USDC. */
  prices: readonly [Address, Address]
}

/** Trade through devnet's stand-in exchange, which burns what it is given and mints what it owes. */
export async function swap(at: Addresses, trader: Address, trade: Trade): Promise<Instruction> {
  const { market, buy, spend, receive, prices } = trade
  const [sold, bought] = buy ? [devnet.usdc, market.mint] : [market.mint, devnet.usdc]
  const [usdc, token, escrow, pool] = await Promise.all([
    tokenAccount(at.vault, devnet.usdc),
    tokenAccount(at.vault, market.mint),
    tokenAccount(at.swapAuthority, sold),
    exchangePool(),
  ])
  const into = buy ? token[0] : usdc[0]
  return {
    programAddress: devnet.program,
    accounts: [
      signs(trader),
      write(at.vault),
      write(usdc[0]),
      write(token[0]),
      read(at.swapAuthority),
      write(escrow[0]),
      read(sold),
      read(prices[0]),
      read(prices[1]),
      read(TOKEN),
      read(devnet.exchange),
      // The exchange's own accounts, which the calls below number from zero.
      read(TOKEN),
      write(escrow[0]),
      write(sold),
      read(at.swapAuthority),
      write(bought),
      write(into),
      read(pool[0]),
    ],
    data: join(
      [5, buy ? 0 : 1, market.number],
      u64(spend),
      u64(receive),
      [usdc[1], token[1], escrow[1], pool[1]],
      exchangeCall([1, 2, 3], BURN, spend),
      exchangeCall([4, 5, 6], MINT, receive),
    ),
  }
}

const MINT = 7
const BURN = 8
const exchangePool = () =>
  getProgramDerivedAddress({ programAddress: devnet.exchange, seeds: ['pool', new Uint8Array(32)] })

/** One call for the stand-in exchange to make to the token program: two accounts it changes and who signs. */
const exchangeCall = ([first, second, signer]: [number, number, number], tag: number, amount: bigint) =>
  join([0, 3, 9, first, 1, second, 1, signer, 2, tag], u64(amount))

/** Devnet's test tokens are free: the exchange mints them for anyone. */
export async function mintTestTokens(to: Address, mint: Address, amount: bigint): Promise<Instruction> {
  const [[account], [pool, bump]] = await Promise.all([tokenAccount(to, mint), exchangePool()])
  return {
    programAddress: devnet.exchange,
    accounts: [read(TOKEN), write(mint), write(account), read(pool)],
    data: join([bump], exchangeCall([1, 2, 3], MINT, amount)),
  }
}

export const PRICE_SIZE = 134

/** Post a test price to an account that devnet's price program owns. The account signs. */
export function postPrice(
  account: Address,
  { feed, exponent }: { feed: string; exponent: number },
  dollars: number,
  time: number,
): Instruction {
  const data = new Uint8Array(PRICE_SIZE)
  const view = new DataView(data.buffer)
  data.set([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd])
  data[40] = 1
  data.set(hex(feed), 41)
  view.setBigInt64(73, BigInt(Math.round(dollars * 10 ** -exponent)), true)
  view.setInt32(89, exponent, true)
  view.setBigInt64(93, BigInt(time), true)
  return { programAddress: devnet.prices, accounts: [pays(account)], data }
}

/** Create an account for `postPrice`. Both sign. */
export const createPriceAccount = (payer: Address, account: Address, lamports: number): Instruction => ({
  programAddress: SYSTEM,
  accounts: [pays(payer), pays(account)],
  data: join([0, 0, 0, 0], u64(lamports), u64(PRICE_SIZE), encode(devnet.prices)),
})
