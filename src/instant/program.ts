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

const systemProgram = address('11111111111111111111111111111111')
const tokenProgram = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const associatedProgram = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const instructionsSysvar = address('Sysvar1nstructions1111111111111111111111111')

// Where devnet keeps everything, from programs/vault/networks/devnet.
export const devnet = {
  program: address('3sLdSRvyMWeBqiHGeMBwWePsG7mDEmiUq4rkYFk499K6'),
  exchange: address('AgDeM1e913tgDZLpNSGnQ8vzeUp6G8xCu1wfFZsfsS8B'),
  prices: address('FBSTwLDErTURtkeCcDo3aQFk5jbkJVcAUcJva9vtC4ag'),
  usdc: address('EBcLL4YbCudRqWrLHSryZZnbSWF3WT2LGrBDB9QFXMYE'),
}

export interface Market {
  // Its place in the vault's list of assets, Vault/Config.lean.
  number: number
  mint: Address
  decimals: number
  feed: string
  // The feed counts in units of 10^this dollars.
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

// Markets the vault doesn't know can still be charted and traded on paper.
export const markets: Partial<Record<Ticker, Market>> = {
  SOL: listing(
    1,
    'APcLYvcrikF648kneSkNqQhhHzvxvPZ7bK9qhUba1noz',
    9,
    'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  ),
  BTC: listing(
    2,
    '6rESit1PNuvpoxiVT3bhV6vpyRA3akAKD3e1WCWoEDXt',
    8,
    'c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33',
  ),
  ETH: listing(
    3,
    '9LAxYE6P7mKK16h5rmvfbLu2H898CibqMd9r7X6NqE66',
    8,
    'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
  ),
  JUP: listing(
    4,
    '6UUENde6PComztWVYaL7wZBo9g8SwgHoiS7JwnsH7MBH',
    6,
    '0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996',
  ),
  RAY: listing(
    5,
    '4EDN5r3KJN7NrUz8NiXbkHXNLBpZMC1XfnCY3XEkTh7t',
    6,
    '91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a',
  ),
  BONK: listing(
    6,
    'GyekvKch64izy9NmmbnKdjX8FVwrMzA15Hc2Fo743CRJ',
    5,
    '72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419',
    -10,
  ),
  WIF: listing(
    7,
    'Gmma7zWKYngQLMvG1virwvMCyPh33Ub7CK5sEvKwZSAY',
    6,
    '4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc',
  ),
}

// The token program's checked transfer, which names the token so that a wallet can show it.
const transferTag = 12
const closeAccountTag = 9
const usdcDecimals = 6

// What went wrong, from the code in an error's text. Vault/Errors.lean numbers all but the first, which is the
// token program's.
const refusals: Record<number, string> = {
  1: 'Not enough in your account.',
  5: 'Another device took over.',
  6: 'Instant trading ran out.',
  9: 'The price wasn’t ready.',
  10: 'The price was too old.',
  12: 'The price moved.',
  13: 'Bad-swap protection is used up for today.',
  14: 'You reached today’s trading limit.',
}
export const refusal = (message: string) =>
  refusals[parseInt(/custom program error: (0x[\da-f]+)/i.exec(message)?.[1] ?? '')]

// The vault's instructions.
const approveTag = 0
const revokeTag = 1
const withdrawTag = 2
const closeTag = 3
const swapTag = 4

const read = (key: Address): AccountMeta => ({ address: key, role: AccountRole.READONLY })
const write = (key: Address): AccountMeta => ({ address: key, role: AccountRole.WRITABLE })
const signs = (key: Address): AccountMeta => ({ address: key, role: AccountRole.READONLY_SIGNER })
const pays = (key: Address): AccountMeta => ({ address: key, role: AccountRole.WRITABLE_SIGNER })

const encode = getAddressEncoder().encode
function u64(value: number | bigint) {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true)
  return bytes
}
const join = (...parts: ArrayLike<number>[]) =>
  Uint8Array.from(parts.flatMap((part) => Array.from(part)))

// The standard token account of `owner` for `mint`, and its bump.
export const tokenAccount = (owner: Address, mint: Address) =>
  getProgramDerivedAddress({
    programAddress: associatedProgram,
    seeds: [encode(owner), encode(tokenProgram), encode(mint)],
  })

export type Addresses = Awaited<ReturnType<typeof addresses>>

// Everything that follows from the owner's address.
export async function addresses(owner: Address) {
  const seeds = [encode(owner)]
  const [vault, bump] = await getProgramDerivedAddress({ programAddress: devnet.program, seeds })
  return { owner, vault, bump }
}

export const vaultSize = 177
// Who can trade a vault and until when, in milliseconds. Undefined if this is not a vault.
export function readVault(data: Uint8Array) {
  if (data.length !== vaultSize) return
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return {
    tradingKey: getAddressDecoder().decode(data, 32),
    until: Number(view.getBigUint64(64, true)) * 1000,
  }
}

// Create `owner`'s token account for `mint`, unless it exists.
export async function openTokenAccount(
  payer: Address,
  owner: Address,
  mint: Address,
): Promise<Instruction> {
  const [account] = await tokenAccount(owner, mint)
  return {
    programAddress: associatedProgram,
    accounts: [
      pays(payer),
      write(account),
      read(owner),
      read(mint),
      read(systemProgram),
      read(tokenProgram),
    ],
    data: Uint8Array.of(1),
  }
}

export const sendSol = (from: Address, to: Address, lamports: number): Instruction => ({
  programAddress: systemProgram,
  accounts: [pays(from), write(to)],
  data: join([2, 0, 0, 0], u64(lamports)),
})

// Move USDC from the owner's own account to the vault's.
export async function deposit(at: Addresses, amount: bigint): Promise<Instruction> {
  const [[from], [to]] = await Promise.all([
    tokenAccount(at.owner, devnet.usdc),
    tokenAccount(at.vault, devnet.usdc),
  ])
  return {
    programAddress: tokenProgram,
    accounts: [write(from), read(devnet.usdc), write(to), signs(at.owner)],
    data: join([transferTag], u64(amount), [usdcDecimals]),
  }
}

export interface Limits {
  // Millionths of a USDC a day. What is used comes back steadily.
  loss: number
  volume: number
}

// Let `key` trade until `expiresAt`, in seconds. The first time, this also opens the vault, whose address must
// already hold the rent for `vaultSize` bytes.
export const approve = (
  at: Addresses,
  key: Address,
  expiresAt: number,
  limits: Limits,
): Instruction => ({
  programAddress: devnet.program,
  accounts: [signs(at.owner), write(at.vault), read(instructionsSysvar), read(systemProgram)],
  data: join([approveTag], encode(key), ...[expiresAt, limits.loss, limits.volume].map(u64), [at.bump]),
})

// Turn trading off. The trading key or the owner can sign.
export const revoke = (at: Addresses, signer: Address): Instruction => ({
  programAddress: devnet.program,
  accounts: [signs(signer), write(at.vault)],
  data: Uint8Array.of(revokeTag),
})

// Send up to `amount` of a token to the owner's own account.
export async function withdraw(at: Addresses, mint: Address, amount: bigint): Promise<Instruction> {
  const [[source], [to]] = await Promise.all([
    tokenAccount(at.vault, mint),
    tokenAccount(at.owner, mint),
  ])
  return {
    programAddress: devnet.program,
    accounts: [
      pays(at.owner),
      read(at.vault),
      read(instructionsSysvar),
      write(source),
      read(mint),
      write(to),
      read(tokenProgram),
    ],
    data: join([withdrawTag], u64(amount), [at.bump]),
  }
}

// Asking to withdraw this much also closes the vault's token account, which returns its rent.
export const everything = 0xffffffffffffffffn

// Close the vault and send its rent to the owner. Its token accounts are separate, and approving a key opens it
// again.
export const close = (at: Addresses): Instruction => ({
  programAddress: devnet.program,
  accounts: [pays(at.owner), write(at.vault), read(instructionsSysvar)],
  data: Uint8Array.of(closeTag),
})

// Close the owner's own empty token account for `mint`.
export async function closeTokenAccount(owner: Address, mint: Address): Promise<Instruction> {
  const [account] = await tokenAccount(owner, mint)
  return {
    programAddress: tokenProgram,
    accounts: [write(account), write(owner), signs(owner)],
    data: Uint8Array.of(closeAccountTag),
  }
}

export interface Trade {
  market: Market
  buy: boolean
  // What the vault gives up and what it must get, in each token's smallest unit.
  spend: bigint
  receive: bigint
  // The price accounts for the token and for USDC.
  prices: readonly [Address, Address]
}

// Trade through devnet's stand-in exchange, which burns what it is given and mints what it owes.
export async function swap(at: Addresses, trader: Address, trade: Trade): Promise<Instruction> {
  const { market, buy, spend, receive, prices } = trade
  const [usdc, token, pool] = await Promise.all([
    tokenAccount(at.vault, devnet.usdc),
    tokenAccount(at.vault, market.mint),
    exchangePool(),
  ])
  const [sold, from, bought, into] = buy
    ? [devnet.usdc, usdc[0], market.mint, token[0]]
    : [market.mint, token[0], devnet.usdc, usdc[0]]
  return {
    programAddress: devnet.program,
    accounts: [
      signs(trader),
      write(at.vault),
      write(usdc[0]),
      write(token[0]),
      read(prices[0]),
      read(prices[1]),
      // The exchange's own accounts, which the calls below number from zero.
      read(tokenProgram),
      write(from),
      write(sold),
      read(trader),
      write(bought),
      write(into),
      read(pool[0]),
      read(devnet.exchange),
    ],
    data: join(
      [swapTag, buy ? 0 : 1, market.number],
      u64(spend),
      u64(receive),
      [usdc[1], token[1], pool[1]],
      exchangeCall([1, 2, 3], burnTag, spend),
      exchangeCall([4, 5, 6], mintTag, receive),
    ),
  }
}

const mintTag = 7
const burnTag = 8
const exchangePool = () =>
  getProgramDerivedAddress({ programAddress: devnet.exchange, seeds: ['pool', new Uint8Array(32)] })

// One call for the stand-in exchange to make to the token program: two accounts it changes and who signs.
const exchangeCall = ([first, second, signer]: [number, number, number], tag: number, amount: bigint) =>
  join([0, 3, 9, first, 1, second, 1, signer, 2, tag], u64(amount))

// Devnet's test tokens are free: the exchange mints them for anyone.
export async function mintTestTokens(to: Address, mint: Address, amount: bigint): Promise<Instruction> {
  const [[account], [pool, bump]] = await Promise.all([tokenAccount(to, mint), exchangePool()])
  return {
    programAddress: devnet.exchange,
    accounts: [read(tokenProgram), write(mint), write(account), read(pool)],
    data: join([bump], exchangeCall([1, 2, 3], mintTag, amount)),
  }
}
