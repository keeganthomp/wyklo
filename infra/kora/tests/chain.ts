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
  appendTransactionMessageInstructions,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPair,
  getAddressDecoder,
  getAddressEncoder,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getProgramDerivedAddress,
  partiallySignTransactionMessageWithSigners,
  pipe,
  createSignerFromKeyPair,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type AccountMeta,
  type Address,
  type GetLatestBlockhashApi,
  type Instruction,
  type KeyPairSigner,
  type Rpc,
} from '@solana/kit'
import { Surfnet } from '@solana/surfpool'

export const SYSTEM = address('11111111111111111111111111111111')
export const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ASSOCIATED = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const INSTRUCTIONS = address('Sysvar1nstructions1111111111111111111111111')
export const USDC = address('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
export const SOL = address('So11111111111111111111111111111111111111112')
const EXCHANGE = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const PRICES = address('rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ')
/** A market as the vault lists it in Vault/Markets.lean. */
export type Market = { number: number; mint: string; feed: string; exponent: number }
export const SOL_MARKET: Market = {
  number: 0,
  mint: SOL,
  feed: 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
  exponent: -8,
}
const USDC_FEED = 'eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a'
export const DOLLAR = 1_000_000

const infra = join(import.meta.dirname, '..')
const build = join(infra, '../../programs/vault/build')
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

export type Vault = Awaited<ReturnType<Chain['openVault']>>
type Send = {
  version?: 0 | 1 | 'legacy'
  priorityFee?: bigint
  feePayer?: Address
}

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
    this.surfnet.deploy({ programId: this.program, soPath: join(build, 'vault.so') })
    if (!mainnet) {
      this.surfnet.deploy({ programId: EXCHANGE, soPath: join(build, 'hostile_exchange.so') })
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

  /** Catch up with the real time, which pools copied from mainnet compare their last trade with. */
  syncClock() {
    const { slot, unixTimestamp } = this.surfnet.vm.clock()
    this.surfnet.vm.setClock(slot + 1, Math.max(unixTimestamp, Math.ceil(Date.now() / 1000) + 5))
  }

  /** What `market` and USDC cost in dollars, as of now. */
  publishPrices(market = SOL_MARKET, dollars = 100) {
    const time = this.surfnet.vm.clock().unixTimestamp
    const publish = (key: Address, feed: string, exponent: number, price: number) => {
      const data = Buffer.alloc(134)
      data.set([0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd])
      data[40] = 1
      data.write(feed, 41, 'hex')
      data.writeBigInt64LE(BigInt(Math.round(price * 10 ** -exponent)), 73)
      data.writeInt32LE(exponent, 89)
      data.writeBigInt64LE(BigInt(time), 93)
      this.surfnet.setAccount(key, 10_000_000, data, PRICES)
    }
    publish(this.tokenPrice, market.feed, market.exponent, dollars)
    publish(this.usdcPrice, USDC_FEED, -8, 1)
  }

  fund(owner: Address, mint: Address, amount: number) {
    this.surfnet.fundToken(owner, mint, amount)
    return address(this.surfnet.getAta(owner, mint))
  }

  async balance(key: Address) {
    return (await this.rpc.getBalance(key).send()).value
  }

  async tokens(key: Address) {
    return BigInt((await this.rpc.getTokenAccountBalance(key).send()).value.amount)
  }

  /** A vault holding 1,000 USDC, with accounts for one market and a trading key approved for an hour. */
  async openVault(market = SOL_MARKET) {
    const [owner, trader] = await Promise.all([newSigner(), newSigner()])
    const derive = (tag: string, key: Address) =>
      getProgramDerivedAddress({ programAddress: this.program, seeds: [tag, encode(key)] })
    const token = (key: Address, mint: Address) =>
      getProgramDerivedAddress({
        programAddress: ASSOCIATED,
        seeds: [encode(key), encode(TOKEN), encode(mint)],
      })
    const mint = address(market.mint)
    const vault = await derive('vlt:', owner.address)
    const swapAuthority = await derive('swp:', vault[0])
    const accounts = await Promise.all([
      token(vault[0], USDC),
      token(vault[0], mint),
      token(swapAuthority[0], USDC),
      token(swapAuthority[0], mint),
    ])
    const [usdc, heldToken, swapUsdc, swapToken] = accounts.map(([key]) => key) as [
      Address,
      Address,
      Address,
      Address,
    ]
    this.fund(vault[0], USDC, 1_000 * DOLLAR)
    this.fund(vault[0], mint, 0)
    this.fund(swapAuthority[0], USDC, 0)
    this.fund(swapAuthority[0], mint, 0)
    // Jupiter often goes through SOL to reach another token.
    this.fund(swapAuthority[0], SOL, 0)
    this.surfnet.fundSol(vault[0], 10_000_000)

    const bumps = accounts.map(([, bump]) => bump)
    const expires = this.surfnet.vm.clock().unixTimestamp + 3_600
    const limits = [expires, 20 * DOLLAR, 200, 10_000 * DOLLAR, 100_000].map(u64)
    await this.send(
      [
        {
          programAddress: this.program,
          accounts: [signs(owner.address), write(vault[0]), read(swapAuthority[0]), read(SYSTEM)],
          data: Uint8Array.of(0, vault[1], swapAuthority[1]),
        },
        {
          programAddress: this.program,
          accounts: [signs(owner.address), write(vault[0]), read(INSTRUCTIONS)],
          data: Buffer.concat([Uint8Array.of(1), Uint8Array.from(encode(trader.address)), ...limits]),
        },
      ],
      [owner],
    )
    return {
      owner,
      trader,
      address: vault[0],
      market,
      usdc,
      token: heldToken,
      swapAuthority: swapAuthority[0],
      swapUsdc,
      swapToken,
      bumps,
    }
  }

  /** Spend `amount` of USDC on SOL at the feed's price, through the dishonest exchange. */
  buy(vault: Vault, amount: number, { extra = [] as AccountMeta[], minimumOut = 0 } = {}): Instruction {
    const keys = [
      TOKEN,
      vault.swapUsdc,
      this.poolUsdc,
      vault.swapAuthority,
      this.poolSol,
      vault.token,
      this.pool,
    ]
    const transfer = (from: number, to: number, authority: number, sum: number) => [
      ...[0, 3, 9, from, 1, to, 1, authority, 2, 3],
      ...u64(sum),
    ]
    const route = keys.map((key, at) => ([1, 2, 4, 5].includes(at) ? write(key) : read(key)))
    const data = [this.poolBump, ...transfer(1, 2, 3, amount), ...transfer(4, 5, 6, amount * 10)]
    return this.swap(vault, 'buy', amount, minimumOut, [...route, ...extra], data)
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
    const buying = side === 'buy'
    const [usdc, token, swapUsdc, swapToken] = vault.bumps
    const bumps = [usdc!, token!, buying ? swapUsdc! : swapToken!]
    return {
      programAddress: this.program,
      accounts: [
        signs(vault.trader.address),
        write(vault.address),
        write(vault.usdc),
        write(vault.token),
        read(vault.swapAuthority),
        write(buying ? vault.swapUsdc : vault.swapToken),
        read(buying ? USDC : address(vault.market.mint)),
        read(this.tokenPrice),
        read(this.usdcPrice),
        read(TOKEN),
        read(EXCHANGE),
        ...route,
      ],
      data: Uint8Array.of(
        5,
        buying ? 0 : 1,
        vault.market.number,
        ...u64(amount),
        ...u64(minimumOut),
        ...bumps,
        ...data,
      ),
    }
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
    const data = Buffer.alloc(82)
    data.writeBigUInt64LE(10n ** 18n, 36)
    data[44] = decimals
    data[45] = 1
    this.surfnet.setAccount(key, 10_000_000, data, TOKEN)
  }
}

/** Build and sign a transaction with every key but the fee payer's, as a browser would. */
export async function buildTransaction(
  rpc: Rpc<GetLatestBlockhashApi>,
  instructions: Instruction[],
  signers: KeyPairSigner[],
  { version = 1, priorityFee = 5_000n, feePayer }: Send & { feePayer: Address },
) {
  const { value: blockhash } = await rpc.getLatestBlockhash().send()
  const known = new Map(signers.map((signer) => [signer.address, signer]))
  const signed = instructions.map((instruction) => ({
    ...instruction,
    accounts: instruction.accounts?.map((account) => {
      const signer = known.get(account.address)
      return signer && account.role >= AccountRole.READONLY_SIGNER ? { ...account, signer } : account
    }),
  }))
  const finish = <T extends ReturnType<typeof createTransactionMessage>>(message: T) =>
    pipe(
      message,
      (m) => {
        const signer = known.get(feePayer)
        return signer
          ? setTransactionMessageFeePayerSigner(signer, m)
          : setTransactionMessageFeePayer(feePayer, m)
      },
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(signed as Instruction[], m),
      partiallySignTransactionMessageWithSigners,
    )
  // Version 1 has no defaults: a limit left out is zero, and the transaction fails.
  const config = {
    computeUnitLimit: 600_000,
    loadedAccountsDataSizeLimit: 2 ** 25,
    priorityFeeLamports: priorityFee,
  }
  const transaction = await (version === 1
    ? finish(setTransactionMessageConfig(config, createTransactionMessage({ version: 1 })))
    : finish(createTransactionMessage({ version })))
  return getBase64EncodedWireTransaction(transaction)
}

const freePort = () =>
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
    .replace('VAULT_PROGRAM', program)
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
        PATH: process.env.PATH,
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
  return { url, apiKey, hmacSecret, feeWallet, log, stop }
}

function collect(child: ChildProcess) {
  let text = ''
  child.stdout?.on('data', (chunk) => (text += chunk))
  child.stderr?.on('data', (chunk) => (text += chunk))
  return () => text
}
