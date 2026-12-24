// A real vault on Solana's devnet, with test money. Orders and prices go through the gate in infra/kora.
import { getWallets } from '@wallet-standard/app'
import type { WalletAccount } from '@wallet-standard/base'
import { address, type Address } from '@solana/addresses'
import type { Instruction } from '@solana/instructions'
import { getTransactionDecoder } from '@solana/transactions'
import { getBase58Decoder } from '@solana/codecs-strings'
import type { Ticker } from '../market/assets.ts'
import { hasKey } from '../shared/keys.ts'
import { signing, type TradingWallet } from '../trading/wallet.ts'
import { Stopped } from './attempt.ts'
import { forgetTradingKey, newTradingKey, tradingKey } from './keys.ts'
import * as program from './program.ts'
import { buildTransaction, type Options } from './transaction.ts'
import type { Account, Step, Vault } from './vault.ts'

const RPC = 'https://api.devnet.solana.com'
const CHAIN = 'solana:devnet'
const MILLIONTHS = 1_000_000
/** Test dollars are free, so there is always this much to add. */
const TEST_MONEY = 1_000
/** Seven days, less two minutes in case this computer's clock is ahead of Solana's. */
const SESSION_SECONDS = 604_800 - 120
const DAY = 86_400
/** What the panel promises: $25 a day lost to bad prices. */
const LIMITS = {
  loss: 25 * MILLIONTHS,
  lossPerSecond: Math.floor((25 * MILLIONTHS) / DAY),
  volume: 100_000 * MILLIONTHS,
  volumePerSecond: Math.floor((100_000 * MILLIONTHS) / DAY),
}
/** The most a version 0 transaction can hold, in bytes. */
const MAX_SIZE = 1_232
/** Solana allows 64 calls in a transaction, and creating a token account takes six. */
const MAX_INSTRUCTIONS = 10
/** How old a price can be when an order starts, in milliseconds. The vault refuses it at ten seconds. */
const PRICE_AGE = 7_000
/** How old it gets, while an order is likely, before the next one is on its way. */
const RENEW_AFTER = 3_500
/** How long an order stays likely after a keystroke. */
const LIKELY_FOR = 30_000
/** A blockhash works for about a minute. */
const BLOCK_AGE = 30_000

/** Solana tried a transaction and did not send it. */
const REJECTED = -32002

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

async function rpc<T>(method: string, ...params: unknown[]): Promise<T> {
  const response = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const { result, error } = (await response.json()) as {
    result: T
    error?: { code: number; message: string }
  }
  if (error?.code === REJECTED) {
    throw new Stopped(
      'failed',
      /insufficient|prior credit/i.test(error.message) ? 'Your wallet needs a little devnet SOL.' : '',
    )
  }
  if (error) throw Error(error.message)
  return result
}

interface Latest {
  blockhash: string
  lastValidBlockHeight: number
}
const latestBlock = async () =>
  (await rpc<{ value: Latest }>('getLatestBlockhash', { commitment: 'confirmed' })).value

interface Status {
  err: unknown
  confirmationStatus: 'processed' | 'confirmed' | 'finalized'
}

/** What was sent last. A sponsored order's id is unknown until the gate answers, so its key finds it instead. */
interface Sent {
  latest: Latest
  signature: string | { of: string; by: Address }
  /** Something else still had to follow it. */
  more?: boolean
}
const FINAL = { commitment: 'finalized' }

/** The id of the order that `by` signed as `of`. */
async function find({ of, by }: { of: string; by: Address }) {
  const recent = await rpc<{ signature: string }[]>('getSignaturesForAddress', by, {
    limit: 5,
    ...FINAL,
  })
  for (const { signature } of recent) {
    const found = await rpc<{ transaction: { signatures: string[] } } | null>(
      'getTransaction',
      signature,
      {
        encoding: 'json',
        maxSupportedTransactionVersion: 1,
        ...FINAL,
      },
    )
    if (found?.transaction.signatures.includes(of)) return signature
  }
  return undefined
}

/** True once it is final, false once it has failed or can never land. Undefined while either is possible. */
async function outcome({ latest, signature }: Sent) {
  // Ask for the height first. An order that is missing after its last block can never land.
  const height = await rpc<number>('getBlockHeight', FINAL)
  const id = typeof signature === 'string' ? signature : await find(signature)
  if (id) {
    const { value } = await rpc<{ value: (Status | null)[] }>('getSignatureStatuses', [id])
    const [status] = value
    if (status?.confirmationStatus === 'finalized') return !status.err
    if (status) return undefined
  }
  return height > latest.lastValidBlockHeight ? false : undefined
}

async function settled(sent: Sent) {
  for (;;) {
    // A lost connection is not an answer. Whoever is waiting has a time limit of their own.
    const landed = await outcome(sent).catch(() => undefined)
    if (landed !== undefined) return landed
    await wait(500)
  }
}

/** Run `load` at most once per `age`, however many ask. A failure is forgotten at once. */
function fresh<T>(age: number, load: () => Promise<T>) {
  let at = -Infinity
  let value: Promise<T>
  return () => {
    if (Date.now() - at < age) return value
    at = Date.now()
    value = load()
    value.catch(() => (at = -Infinity))
    return value
  }
}

/** Prices that stay ready while someone fills in an order, so that a tap only has to send the trade. */
function priceBook(load: (symbol: Ticker) => Promise<Posted & { age: number }>) {
  const book = new Map<Ticker, { posted: Posted; at: number }>()
  const loading = new Map<Ticker, Promise<Posted>>()
  function renew(symbol: Ticker) {
    let next = loading.get(symbol)
    if (!next) {
      next = load(symbol)
        .then(({ age, ...posted }) => {
          book.set(symbol, { posted, at: Date.now() - age })
          return posted
        })
        .finally(() => loading.delete(symbol))
      loading.set(symbol, next)
    }
    return next
  }
  const age = (symbol: Ticker) => Date.now() - (book.get(symbol)?.at ?? 0)
  return {
    renew: (symbol: Ticker) => (age(symbol) > RENEW_AFTER ? renew(symbol) : undefined),
    async get(symbol: Ticker) {
      return age(symbol) < PRICE_AGE ? book.get(symbol)!.posted : renew(symbol)
    },
  }
}

/** The signatures and message a wallet returned must be for exactly what it was given. */
function sameMessage(before: Uint8Array, after: Uint8Array) {
  const [a, b] = [before, after].map((bytes) => getTransactionDecoder().decode(bytes).messageBytes)
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

/** A price the gate has just put on chain, and the accounts that hold it. */
interface Posted {
  dollars: number
  accounts: [Address, Address]
}

interface Connected {
  wallet: TradingWallet
  account: WalletAccount
  at: program.Addresses
}

export function devnetVault(gate: string): Vault {
  let connected: Connected | undefined
  let account: Account = { wallet: TEST_MONEY, cash: 0, held: {}, until: 0 }
  let trader: Address | undefined
  let opened = false
  let last: Sent | undefined

  const usable = () =>
    getWallets()
      .get()
      .filter(
        (wallet): wallet is TradingWallet =>
          wallet.chains.includes(CHAIN) &&
          signing in wallet.features &&
          'standard:connect' in wallet.features,
      )

  async function ask<T>(path: string, content: object): Promise<T> {
    const response = await fetch(gate + path, { method: 'POST', body: JSON.stringify(content) })
    const answer = (await response.json()) as T & { error?: string }
    // Only a 400 says that nothing was sent.
    if (response.status === 400) throw new Stopped('failed', answer.error)
    if (!response.ok) throw Error(answer.error)
    return answer
  }

  /** Read the vault and what it holds. */
  async function refresh() {
    const { at } = connected!
    const symbols = Object.keys(program.markets).filter((key) =>
      hasKey(program.markets, key),
    ) as Ticker[]
    const mints = [program.devnet.usdc, ...symbols.map((symbol) => program.markets[symbol].mint)]
    const tokens = await Promise.all(
      mints.map(async (mint) => (await program.tokenAccount(at.vault, mint))[0]),
    )
    const { value } = await rpc<{ value: ({ data: [string]; owner: string } | null)[] }>(
      'getMultipleAccounts',
      [at.vault, ...tokens],
      { encoding: 'base64', ...FINAL },
    )
    const [vault, ...balances] = value.map((found) => found && fromBase64(found.data[0]))
    const amount = (data: Uint8Array | null | undefined) =>
      data ? Number(new DataView(data.buffer).getBigUint64(64, true)) : 0
    const state =
      value[0]?.owner === program.devnet.program && vault ? program.readVault(vault) : undefined
    opened = !!state
    trader = state && (await tradingKey(state.tradingKey)) ? state.tradingKey : undefined
    const held: Account['held'] = {}
    symbols.forEach((symbol, i) => {
      const units = amount(balances[i + 1]) / 10 ** program.markets[symbol].decimals
      if (units) held[symbol] = units
    })
    account = {
      wallet: TEST_MONEY,
      cash: amount(balances[0]) / MILLIONTHS,
      held,
      // A key from another browser is no use in this one.
      until: trader ? state!.until : 0,
    }
    return account
  }

  /** Have the wallet approve everything at once, then send it in order. */
  async function approve(groups: Instruction[][], step: Step) {
    const { wallet, account: signer, at } = connected!
    const latest = await latestBlock()
    const unsigned = await Promise.all(
      groups.map((instructions) =>
        buildTransaction(instructions, [], {
          version: 0,
          feePayer: at.owner,
          latest: lifetime(latest),
        }),
      ),
    )
    const signed = await wallet.features[signing].signTransaction(
      ...unsigned.map((transaction) => ({ account: signer, chain: CHAIN, transaction }) as const),
    )
    const wires = signed.map(({ signedTransaction }) => signedTransaction)
    if (wires.length !== unsigned.length || !wires.every((wire, i) => sameMessage(unsigned[i], wire)))
      throw new Stopped('failed', 'Your wallet changed the request.')
    for (const [i, wire] of wires.entries()) {
      const signature = getBase58Decoder().decode(
        Object.values(getTransactionDecoder().decode(wire).signatures)[0]!,
      )
      last = { latest, signature, more: i < wires.length - 1 }
      if (i === 0) step.sent()
      step.signal.throwIfAborted()
      await rpc('sendTransaction', base64(wire), {
        encoding: 'base64',
        preflightCommitment: 'confirmed',
      })
      if (!(await settled(last))) throw new Stopped('failed')
    }
  }

  /** Send one instruction that the trading key signs and Wyklo pays for. */
  async function sponsored(make: (key: Address) => Instruction | Promise<Instruction>, step: Step) {
    const signer = trader && (await tradingKey(trader))
    if (!signer) throw new Stopped('failed', 'Turn on instant trading again.')
    const [payer, instruction, latest] = await Promise.all([feeWallet(), make(signer.address), block()])
    const transaction = await buildTransaction([instruction], [signer], {
      feePayer: payer,
      latest: lifetime(latest),
    })
    // Two equal orders with one blockhash would be the same transaction, and only the first would count.
    block = fresh(BLOCK_AGE, latestBlock)
    const of = getBase58Decoder().decode(
      getTransactionDecoder().decode(transaction).signatures[signer.address]!,
    )
    last = { latest, signature: { of, by: signer.address } }
    step.sent()
    // The gate answers once the order is final.
    const { signature, landed } = await ask<{ signature: string; landed?: boolean }>('/send', {
      transaction: base64(transaction),
    })
    last = { latest, signature }
    if (!(landed ?? (await settled(last)))) throw new Stopped('failed')
  }
  const feeWallet = fresh(Infinity, async () => {
    const response = await fetch(gate + '/wallet')
    if (!response.ok) throw Error('No fee wallet')
    return ((await response.json()) as { feeWallet: Address }).feeWallet
  })
  let block = fresh(BLOCK_AGE, latestBlock)
  const prices = priceBook((symbol) => ask('/prices', { symbol }))
  /** Get ready for an order, for as long as one seems likely. */
  let likely: { symbol: Ticker; until: number } | undefined
  async function keepReady() {
    for (;;) {
      if (!likely || Date.now() > likely.until || document.visibilityState !== 'visible') break
      await Promise.all([prices.renew(likely.symbol), block(), feeWallet()]).catch(() => {})
      await wait(500)
    }
    likely = undefined
  }

  async function allow() {
    const { at } = connected!
    const key = await newTradingKey()
    return program.approve(at, key, Math.floor(Date.now() / 1000) + SESSION_SECONDS, LIMITS)
  }

  /** What it takes to open a vault with room for every market, as few transactions as fit. */
  async function opening() {
    const { at } = connected!
    const { usdc } = program.devnet
    const open = (holder: Address, mint: Address) => program.openTokenAccount(at.owner, holder, mint)
    const size = async (instructions: Instruction[]) =>
      (
        await buildTransaction(instructions, [], {
          version: 0,
          feePayer: at.owner,
          latest: lifetime({ blockhash: at.owner, lastValidBlockHeight: 0 }),
        })
      ).length
    const rent = await rpc<number>('getMinimumBalanceForRentExemption', program.VAULT_SIZE)
    const groups: Instruction[][] = [
      [
        program.sendSol(at.owner, at.vault, rent),
        program.create(at),
        await open(at.vault, usdc),
        await open(at.swapAuthority, usdc),
      ],
    ]
    for (const { mint } of Object.values(program.markets)) {
      const pair = [await open(at.vault, mint), await open(at.swapAuthority, mint)]
      const group = groups[groups.length - 1]
      const longer = [...group, ...pair]
      if (longer.length <= MAX_INSTRUCTIONS && (await size(longer)) <= MAX_SIZE) group.push(...pair)
      else groups.push(pair)
    }
    return groups
  }

  const change = async (instructions: Instruction[], step: Step) => {
    // The first time, open the vault too. It all fits in one approval.
    const groups = opened ? [] : await opening()
    await approve([...groups, instructions], step)
    return refresh()
  }

  return {
    practice: true,
    wallets: () => usable().map(({ name }) => name),
    async connect(name) {
      const wallet = usable().find((found) => found.name === name)
      if (!wallet) throw Error('Wallet not found')
      const { accounts } = await wallet.features['standard:connect'].connect()
      const chosen = accounts[0] ?? wallet.accounts[0]
      if (!chosen) throw Error('No account')
      connected = { wallet, account: chosen, at: await program.addresses(address(chosen.address)) }
      return refresh()
    },
    async add(dollars, step) {
      const { at } = connected!
      const amount = BigInt(Math.round(dollars * MILLIONTHS))
      const mint = await program.mintTestTokens(at.vault, program.devnet.usdc, amount)
      return change(account.until > Date.now() ? [mint] : [mint, await allow()], step)
    },
    async withdraw(dollars, step) {
      const { at } = connected!
      const { usdc } = program.devnet
      const amount = BigInt(Math.round(dollars * MILLIONTHS))
      return change(
        [
          await program.openTokenAccount(at.owner, at.owner, usdc),
          await program.withdraw(at, usdc, amount),
        ],
        step,
      )
    },
    turnOn: async (step) => change([await allow()], step),
    async turnOff(step) {
      const key = trader
      await sponsored((signer) => program.revoke(connected!.at, signer), step)
      if (key) await forgetTradingKey(key)
      return refresh()
    },
    prepare(symbol) {
      if (!trader) return
      const running = likely
      likely = { symbol, until: Date.now() + LIKELY_FOR }
      if (!running) void keepReady()
    },
    async trade({ symbol, buy, dollars }, step) {
      const market = program.markets[symbol]
      const { dollars: price, accounts } = await prices.get(symbol)
      const scale = 10 ** market.decimals
      const owned = Math.round((account.held[symbol] ?? 0) * scale)
      const asked = Math.floor((dollars / price) * scale)
      // The chart's price is a moment older. Selling within 1% of everything means everything.
      const units = !buy && asked > owned * 0.99 ? owned : asked
      const cash = buy
        ? Math.round(dollars * MILLIONTHS)
        : Math.floor((units / scale) * price * MILLIONTHS)
      const [spend, receive] = (buy ? [cash, units] : [units, cash]).map(BigInt)
      await sponsored(
        (signer) =>
          program.swap(connected!.at, signer, { market, buy, spend, receive, prices: accounts }),
        step,
      )
      return refresh()
    },
    async check() {
      const landed = await outcome(last!)
      if (landed === undefined) throw Error('Still unknown')
      return { landed: landed && !last!.more, account: await refresh() }
    },
  }
}

const lifetime = ({ blockhash, lastValidBlockHeight }: Latest) =>
  ({ blockhash, lastValidBlockHeight: BigInt(lastValidBlockHeight) }) as unknown as Options['latest']
