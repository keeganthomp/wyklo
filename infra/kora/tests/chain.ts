// A local Solana with the vault, a dishonest exchange in Jupiter's place, prices and Kora. Every key is made up
// for one run. Given a mainnet RPC, it reads the real Jupiter, pools and prices from there instead. Nothing is
// ever sent to mainnet.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import {
  AccountRole,
  address,
  assertAccountExists,
  createSolanaRpc,
  fetchEncodedAccount,
  generateKeyPair,
  getAddressDecoder,
  getAddressEncoder,
  getAddressFromPublicKey,
  getBase58Decoder,
  getProgramDerivedAddress,
  createSignerFromKeyPair,
  type AccountMeta,
  type Address,
  type Base64EncodedWireTransaction,
  type GetLatestBlockhashApi,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
} from '@solana/kit'
import { Surfnet } from '@solana/surfpool'
import { assets } from '../../../src/market/assets.ts'
import { buildTransaction as build, type Options } from '../../../src/instant/transaction.ts'

export const SYSTEM = address('11111111111111111111111111111111')
export const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ASSOCIATED = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const INSTRUCTIONS = address('Sysvar1nstructions1111111111111111111111111')
export const USDC = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const SOL = address('So11111111111111111111111111111111111111112')
const EXCHANGE = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const PRICES = address('rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ')
/** A token on the vault's list, priced by a feed that counts in units of 10^`exponent` dollars. */
export type Market = { mint: string; feed: string; exponent: number }
export const SOL_MARKET: Market = {
  mint: SOL,
  feed: 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  exponent: -8,
}
export const USDC_FEED = 'eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a'
export const DOLLAR = 1_000_000

const infra = join(import.meta.dirname, '..')
export const built = join(infra, '../../programs/vault/build')
const encode = getAddressEncoder().encode
const u64 = (value: number | bigint) => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(BigInt(value))
  return bytes
}
const read = (key: Address): AccountMeta => ({ address: key, role: AccountRole.READONLY })
const write = (key: Address): AccountMeta => ({ address: key, role: AccountRole.WRITABLE })
const signs = (key: Address): AccountMeta => ({ address: key, role: AccountRole.READONLY_SIGNER })
export const newAddress = async () => (await newSigner()).address
export const newSigner = async () => createSignerFromKeyPair(await generateKeyPair())

/** A Pyth price, as its program stores it. */
export function priceUpdate(feed: string, exponent: number, dollars: number, time: number) {
  const data = Buffer.alloc(134)
  data.set([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd])
  data[40] = 1
  data.write(feed, 41, 'hex')
  data.writeBigInt64LE(BigInt(Math.round(dollars * 10 ** -exponent)), 73)
  data.writeInt32LE(exponent, 89)
  data.writeBigInt64LE(BigInt(time), 93)
  return data
}

/** A token, which `authority` can make more of. */
export function mintAccount(decimals: number, authority?: Address) {
  const data = Buffer.alloc(82)
  if (authority) data.set([1, 0, 0, 0, ...encode(authority)])
  data.writeBigUInt64LE(10n ** 18n, 36)
  data[44] = decimals
  data[45] = 1
  return data
}

/** Where a mint says how many shares each token stands for. Only stocks do. */
function multiplier(mint: Buffer) {
  const [firstExtension, multiplierType] = [166, 25]
  let offset = firstExtension
  while (offset < mint.length && mint.readUInt16LE(offset) !== multiplierType)
    offset += 4 + mint.readUInt16LE(offset + 2)
  return offset < mint.length ? offset : 0
}

export type Vault = Awaited<ReturnType<Chain['openVault']>>
type Send = Partial<Omit<Options, 'latest'>>

export class Chain {
  readonly surfnet: Surfnet
  readonly rpc: ReturnType<typeof createSolanaRpc>
  readonly rpcUrl: string
  readonly payer: KeyPairSigner
  readonly program: Address
  readonly tokenPrice: Address
  readonly usdcPrice: Address
  readonly pool: Address
  readonly poolBump: number
  readonly poolUsdc: Address
  readonly poolSol: Address

  private constructor(keys: {
    payer: KeyPairSigner
    addresses: Address[]
    pool: readonly [Address, number]
    mainnet: string | undefined
  }) {
    const { mainnet } = keys
    this.surfnet = Surfnet.startWithConfig(mainnet ? { remoteRpcUrl: mainnet } : { offline: true })
    this.rpcUrl = this.surfnet.rpcUrl
    this.rpc = createSolanaRpc(this.rpcUrl)
    this.payer = keys.payer
    ;[this.program, this.tokenPrice, this.usdcPrice] = keys.addresses as [Address, Address, Address]
    ;[this.pool, this.poolBump] = keys.pool
    this.surfnet.fundSol(this.payer.address, 1_000_000_000)
    this.surfnet.deploy({ programId: this.program, soPath: join(built, 'vault.so') })
    if (!mainnet) {
      this.surfnet.deploy({ programId: EXCHANGE, soPath: join(built, 'hostile_exchange.so') })
      this.setMint(USDC, 6)
      this.setMint(SOL, 9)
    }
    this.poolUsdc = this.fund(this.pool, USDC, 1_000_000 * DOLLAR)
    this.poolSol = this.fund(this.pool, SOL, 10_000_000_000_000)
    this.publishPrices()
  }

  static async start(mainnet?: string) {
    const addresses = await Promise.all([newAddress(), newAddress(), newAddress()])
    const pool = await getProgramDerivedAddress({
      programAddress: EXCHANGE,
      seeds: ['pool', new Uint8Array(32)],
    })
    return new Chain({ payer: await newSigner(), addresses, pool, mainnet })
  }

  /** Go a little past the real time. Pools are copied from mainnet when a trade needs them, which can take a while, and
   * refuse a clock that is behind their last trade. */
  syncClock() {
    const { slot, unixTimestamp } = this.surfnet.vm.clock()
    this.surfnet.vm.setClock(slot + 1, Math.max(unixTimestamp, Math.ceil(Date.now() / 1000) + 30))
  }

  /** What `market` and USDC cost in dollars, as of now. */
  publishPrices(market = SOL_MARKET, dollars = 100) {
    const time = this.surfnet.vm.clock().unixTimestamp
    const publish = (key: Address, feed: string, exponent: number, price: number) =>
      this.surfnet.setAccount(key, 10_000_000, priceUpdate(feed, exponent, price, time), PRICES)
    publish(this.tokenPrice, market.feed, market.exponent, dollars)
    publish(this.usdcPrice, USDC_FEED, -8, 1)
  }

  fund(owner: Address, mint: Address, amount: number, tokenProgram: Address = TOKEN) {
    this.surfnet.fundToken(owner, mint, amount, tokenProgram)
    return address(this.surfnet.getAta(owner, mint, tokenProgram))
  }

  async balance(key: Address) {
    return (await this.rpc.getBalance(key).send()).value
  }

  async tokens(key: Address) {
    return BigInt((await this.rpc.getTokenAccountBalance(key).send()).value.amount)
  }

  /** Put a market on the vault's list as if it had been there for years. A real one waits three days. */
  private async list({ mint, feed }: Market, multiplier: number) {
    const seeds = [encode(address(mint)), 'list']
    const [listing] = await getProgramDerivedAddress({ programAddress: this.program, seeds })
    const data = Buffer.alloc(80)
    data.set(encode(address(mint)))
    data.write(feed, 32, 'hex')
    data.writeUInt32LE(multiplier, 64)
    this.surfnet.setAccount(listing, 10_000_000, data, this.program)
    return listing
  }

  /** A vault holding 1,000 USDC, with accounts for one market and a trading key approved for an hour. */
  async openVault(market = SOL_MARKET) {
    const [owner, trader] = await Promise.all([newSigner(), newSigner()])
    const [vault, bump] = await getProgramDerivedAddress({
      programAddress: this.program,
      seeds: [encode(owner.address)],
    })
    const mint = address(market.mint)
    const { data, programAddress: tokenProgram } = await fetchEncodedAccount(this.rpc, mint).then(
      (account) => (assertAccountExists(account), account),
    )
    const token = (mint: Address, tokenProgram: Address) =>
      getProgramDerivedAddress({
        programAddress: ASSOCIATED,
        seeds: [encode(vault), encode(tokenProgram), encode(mint)],
      })
    const [[usdc, usdcBump], [heldToken, tokenBump]] = await Promise.all([
      token(USDC, TOKEN),
      token(mint, tokenProgram),
    ])
    const listing = await this.list(market, multiplier(Buffer.from(data)))
    this.fund(vault, USDC, 1_000 * DOLLAR)
    this.fund(vault, mint, 0, tokenProgram)
    this.surfnet.fundSol(vault, 10_000_000)

    const expires = this.surfnet.vm.clock().unixTimestamp + 3_600
    const limits = [expires, 20 * DOLLAR, 10_000 * DOLLAR].map(u64)
    const approve: Instruction = {
      programAddress: this.program,
      accounts: [signs(owner.address), write(vault), read(INSTRUCTIONS), read(SYSTEM)],
      data: Buffer.concat([
        Uint8Array.of(0),
        Uint8Array.from(encode(trader.address)),
        ...limits,
        Uint8Array.of(bump),
      ]),
    }
    await this.send([approve], [owner])
    return {
      owner,
      trader,
      address: vault,
      bump,
      market,
      listing,
      tokenProgram,
      usdc,
      token: heldToken,
      bumps: [usdcBump, tokenBump],
    }
  }

  /** Someone's own wallet with 1,000 USDC, no SOL and nowhere to hold any. */
  async openWallet() {
    const owner = await newSigner()
    const usdc = this.fund(owner.address, USDC, 1_000 * DOLLAR)
    return { owner, usdc, token: address(this.surfnet.getAta(owner.address, SOL, TOKEN)) }
  }

  /** Open the account in which `owner` holds a token, at `payer`'s cost. */
  async openAccount(payer: Address, owner: Address, mint: Address): Promise<Instruction> {
    return {
      programAddress: ASSOCIATED,
      accounts: [
        { address: payer, role: AccountRole.WRITABLE_SIGNER },
        write(address(this.surfnet.getAta(owner, mint, TOKEN))),
        read(owner),
        read(mint),
        read(SYSTEM),
        read(TOKEN),
      ],
      data: Uint8Array.of(1),
    }
  }

  /** What the exchange moves for a trade of `amount` USDC, as `trader` with these accounts. */
  private route(trader: Address, usdc: Address, token: Address, amount: number) {
    const keys = [TOKEN, usdc, this.poolUsdc, trader, this.poolSol, token, this.pool]
    const transfer = (from: number, to: number, authority: number, sum: number) => [
      ...[0, 3, 9, from, 1, to, 1, authority, 2, 3],
      ...u64(sum),
    ]
    return {
      accounts: keys.map((key, at) => ([1, 2, 4, 5].includes(at) ? write(key) : read(key))),
      data: [this.poolBump, ...transfer(1, 2, 3, amount), ...transfer(4, 5, 6, amount * 10)],
    }
  }

  /** As `buy`, from someone's own wallet and without a vault. */
  order({ owner, usdc, token }: Awaited<ReturnType<Chain['openWallet']>>, amount: number): Instruction {
    const { accounts, data } = this.route(owner.address, usdc, token, amount)
    return {
      programAddress: EXCHANGE,
      accounts: accounts.map((key) => (key.address === owner.address ? signs(key.address) : key)),
      data: Uint8Array.from(data),
    }
  }

  /** Spend `amount` of USDC on SOL at the feed's price, through the dishonest exchange. It then makes `calls`, which
   * number the accounts in `extra` from 7. */
  buy(
    vault: Vault,
    amount: number,
    { extra = [] as AccountMeta[], calls = [] as number[], minimumOut = 0 } = {},
  ): Instruction {
    const route = this.route(vault.trader.address, vault.usdc, vault.token, amount)
    return this.swap(
      vault,
      'buy',
      amount,
      minimumOut,
      [...route.accounts, ...extra],
      [...route.data, ...calls],
    )
  }

  /** Trade `amount` of USDC or the token through the exchange, which gets `route` and `data`. */
  swap(
    vault: Vault,
    side: 'buy' | 'sell',
    amount: number,
    minimumOut: number,
    route: AccountMeta[],
    data: Iterable<number>,
  ): Instruction {
    return {
      programAddress: this.program,
      accounts: [
        signs(vault.trader.address),
        write(vault.address),
        write(vault.usdc),
        write(vault.token),
        read(this.tokenPrice),
        read(this.usdcPrice),
        read(vault.listing),
        read(address(vault.market.mint)),
        ...route,
        read(EXCHANGE),
      ],
      data: Uint8Array.of(
        4,
        side === 'buy' ? 0 : 1,
        ...u64(amount),
        ...u64(minimumOut),
        ...vault.bumps,
        ...data,
      ),
    }
  }

  /** Send all of a vault's tokens to its owner and close their account. */
  async withdraw({ owner, address: vault, bump, market, token, tokenProgram }: Vault) {
    const mint = address(market.mint)
    const destination = this.fund(owner.address, mint, 0, tokenProgram)
    this.surfnet.fundSol(owner.address, 10_000_000)
    const everything = Buffer.alloc(8, 0xff)
    const instruction: Instruction = {
      programAddress: this.program,
      accounts: [
        { address: owner.address, role: AccountRole.WRITABLE_SIGNER },
        read(vault),
        read(INSTRUCTIONS),
        write(token),
        read(mint),
        write(destination),
        read(tokenProgram),
      ],
      data: Uint8Array.of(2, ...everything, bump),
    }
    await this.send([instruction], [owner])
    return destination
  }

  /** As `buildTransaction`, paid for by the test unless told otherwise. */
  build(instructions: Instruction[], signers: KeyPairSigner[], options: Send = {}) {
    return buildTransaction(this.rpc, instructions, signers, {
      feePayer: this.payer.address,
      ...options,
    })
  }

  /** Send without Kora: the test's own payer covers the fee. */
  async send(instructions: Instruction[], signers: KeyPairSigner[]) {
    const wire = await this.build(instructions, [this.payer, ...signers])
    const signature = await this.rpc
      .sendTransaction(wire, { encoding: 'base64', skipPreflight: true })
      .send()
    const { value } = await this.rpc.getSignatureStatuses([signature]).send()
    if (value[0]?.err)
      throw new Error(JSON.stringify(value[0].err, (_, v) => (typeof v === 'bigint' ? Number(v) : v)))
  }

  private setMint(key: Address, decimals: number) {
    this.surfnet.setAccount(key, 10_000_000, mintAccount(decimals), TOKEN)
  }
}

/** A signed transaction in base64. Without the fee payer's key, it is what a browser sends to Wyklo. */
export async function buildTransaction(
  rpc: Rpc<GetLatestBlockhashApi>,
  instructions: Instruction[],
  signers: KeyPairSigner[],
  options: Send & { feePayer: Address },
) {
  const { value: latest } = await rpc.getLatestBlockhash().send()
  const bytes = await build(instructions, signers, { ...options, latest })
  return Buffer.from(bytes).toString('base64') as Base64EncodedWireTransaction
}

const newerTokens = Object.values(assets).flatMap(({ mint, token2022 }) => (token2022 ? [mint] : []))

export const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

/** Kora with this folder's real settings. Only the vault's address, the limits and where the key lives differ. */
export async function startKora(
  { program, rpcUrl }: { program: Address; rpcUrl: string },
  { tradesPerDay = 100 } = {},
) {
  const folder = mkdtempSync(join(tmpdir(), 'wyklo-kora-'))
  const [port, metrics, redisPort] = await Promise.all([freePort(), freePort(), freePort()])
  const settings = readFileSync(join(infra, 'kora.toml'), 'utf8')
    .replace('PAID_PROGRAMS', [EXCHANGE, program].join('", "'))
    .replace('NEWER_TOKENS', newerTokens.join('", "'))
    .replace('max = 100', `max = ${tradesPerDay}`)
    .replace('port = 8080', `port = ${metrics}`)
  writeFileSync(join(folder, 'kora.toml'), settings)
  writeFileSync(
    join(folder, 'signers.toml'),
    '[signer_pool]\nstrategy = "round_robin"\n[[signers]]\nname = "test"\ntype = "memory"\nprivate_key_env = "TEST_WALLET"\n',
  )
  const { publicKey, secretKey } = Surfnet.newKeypair()
  const feeWallet = address(publicKey)

  const apiKey = crypto.randomUUID()
  const hmacSecret = crypto.randomUUID() + crypto.randomUUID()
  const url = `http://127.0.0.1:${port}`
  const redis = spawn('redis-server', ['--port', `${redisPort}`, '--bind', '127.0.0.1', '--save', ''])
  for await (const line of redis.stdout) if (`${line}`.includes('Ready to accept connections')) break
  const args = ['--config', 'kora.toml', '--rpc-url', rpcUrl]
  const kora = spawn(
    process.env.KORA_BIN ?? 'kora',
    [...args, 'rpc', 'start', '--signers-config', 'signers.toml', '-p', `${port}`],
    {
      cwd: folder,
      env: {
        ...process.env,
        KORA_API_KEY: apiKey,
        KORA_HMAC_SECRET: hmacSecret,
        KORA_REDIS_URL: `redis://127.0.0.1:${redisPort}`,
        TEST_WALLET: getBase58Decoder().decode(Uint8Array.from(secretKey)),
      },
    },
  )
  const log = collect(kora)
  const stop = () => {
    kora.kill()
    redis.kill()
  }
  for (let tries = 0; ; tries++) {
    const live = await fetch(`${url}/liveness`).catch(() => null)
    if (live?.ok) break
    if (tries > 100 || kora.exitCode !== null) {
      stop()
      throw new Error(`Kora did not start:\n${log()}`)
    }
    await wait(100)
  }
  const redisUrl = `redis://127.0.0.1:${redisPort}`
  return { url, redisUrl, apiKey, hmacSecret, feeWallet, log, stop }
}

function collect(child: ChildProcess) {
  let text = ''
  child.stdout?.on('data', (chunk) => (text += chunk))
  child.stderr?.on('data', (chunk) => (text += chunk))
  return () => text
}
