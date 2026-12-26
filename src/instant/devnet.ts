// A real vault on Solana's devnet, with test money. Orders and prices go through the gate in infra/kora.
import { getWallets } from '@wallet-standard/app'
import type { WalletAccount } from '@wallet-standard/base'
import { address, type Address } from '@solana/addresses'
import type { Instruction } from '@solana/instructions'
import { getTransactionDecoder } from '@solana/transactions'
import { getBase58Decoder } from '@solana/codecs-strings'
import type { Ticker } from '../market/assets.ts'
import { daySeconds } from '../market/timeline.ts'
import { fromBase64, sameBytes, toBase64 } from '../shared/bytes.ts'
import { keys } from '../shared/keys.ts'
import { needsV1, signing, signsV1, type TradingWallet } from '../trading/wallet.ts'
import { Stopped, Unreachable, wait, type Step } from '../trading/attempt.ts'
import { forgetTradingKey, newTradingKey, tradingKey } from './keys.ts'
import * as program from './program.ts'
import { buildTransaction, type Options } from './transaction.ts'
import { testMoney, type Account, type Vault } from './vault.ts'

const rpcUrl = 'https://api.devnet.solana.com'
const devnetChain = 'solana:devnet'
const millionths = 1000000
// Seven days, less two minutes in case this computer's clock is ahead of Solana's.
const sessionSeconds = 7 * daySeconds - 120
// What the panel promises: $25 a day lost to bad prices.
const sessionLimits = {
  loss: 25 * millionths,
  volume: 100000 * millionths,
}
// What Solana charges for a transaction with one signature, in billionths of a SOL.
const signatureFee = 5000
const tokenSize = 165
// The most a transaction can hold: its size in bytes, the accounts it names and the calls it makes.
const maxSize = 4096
const maxAccounts = 64
const maxCalls = 64
// How old a price can be when an order starts, in milliseconds. The vault refuses it at ten seconds.
const priceAge = 7000
// How old it gets, while an order is likely, before the next one is on its way.
const renewAfter = 3500
// How long an order stays likely after the ticket opens or a keystroke.
const likelyFor = 30000
// A blockhash works for about a minute.
const blockAge = 30000

// How long to wait before each new try when the network turns a request away for being one too many.
const retries = [400, 1000, 2000]
// Solana tried a transaction and did not send it.
const rejected = -32002

async function reach(url: string, init?: RequestInit) {
  for (let tries = 0; ; tries++) {
    const response = await fetch(url, init).catch(() => {
      throw new Unreachable('No connection.')
    })
    // It was turned away unread, so asking again can never do anything twice.
    if (response.status !== 429) return response
    if (tries === retries.length) throw new Unreachable('Solana is busy.')
    await wait(retries[tries])
  }
}

async function rpc<T>(method: string, ...params: unknown[]): Promise<T> {
  const response = await reach(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const { result, error } = (await response.json()) as {
    result: T
    error?: { code: number; message: string }
  }
  if (error?.code === rejected) {
    throw new Stopped(
      'failed',
      /insufficient (?:lamports|funds for)|prior credit/i.test(error.message)
        ? 'Your wallet needs more SOL.'
        : /blockhash/i.test(error.message)
          ? 'That took too long.'
          : program.refusal(error.message),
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

// What was sent last. A sponsored order's id is unknown until the gate answers, so its key finds it instead.
interface Sent {
  latest: Latest
  signature: string | { of: string; by: Address }
  // Something else still had to follow it.
  more?: boolean
}
const whenFinal = { commitment: 'finalized' }

// The id of the order that `by` signed as `of`.
async function find({ of, by }: { of: string; by: Address }) {
  const recent = await rpc<{ signature: string }[]>('getSignaturesForAddress', by, {
    limit: 5,
    ...whenFinal,
  })
  for (const { signature } of recent) {
    const found = await rpc<{ transaction: { signatures: string[] } } | null>(
      'getTransaction',
      signature,
      {
        encoding: 'json',
        maxSupportedTransactionVersion: 1,
        ...whenFinal,
      },
    )
    if (found?.transaction.signatures.includes(of)) return signature
  }
  return undefined
}

// True once it is final, false once it has failed or can never land. Undefined while either is possible.
async function outcome({ latest, signature }: Sent) {
  // Ask for the height first. An order that is missing after its last block can never land.
  const height = await rpc<number>('getBlockHeight', whenFinal)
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
  // Nothing is final sooner than this, and devnet turns away anyone who asks too often.
  await wait(800)
  for (;;) {
    // A lost connection is not an answer. Whoever is waiting has a time limit of their own.
    const landed = await outcome(sent).catch(() => undefined)
    if (landed !== undefined) return landed
    await wait(500)
  }
}

// Run `load` at most once per `age`, however many ask. A failure is forgotten at once.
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

// Prices that stay ready while someone fills in an order, so that a tap only has to send the trade.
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
    renew: (symbol: Ticker) => (age(symbol) > renewAfter ? renew(symbol) : undefined),
    async get(symbol: Ticker) {
      return age(symbol) < priceAge ? book.get(symbol)!.posted : renew(symbol)
    },
  }
}

// The signatures and message a wallet returned must be for exactly what it was given.
function sameMessage(before: Uint8Array, after: Uint8Array) {
  const [a, b] = [before, after].map((bytes) => getTransactionDecoder().decode(bytes).messageBytes)
  return sameBytes(a, b)
}

// A price the gate has just put on chain, and the accounts that hold it.
interface Posted {
  dollars: number
  accounts: [Address, Address]
}

// An account as the network returns it.
type Stored = { data: [string]; owner: string; lamports: number } | null

// Instructions that belong in one transaction, and how many calls they make in all.
interface Part {
  instructions: Instruction[]
  calls: number
}
// Creating a token account takes six calls, and withdrawing all of a token takes three.
const callsToOpen = 6
const callsToEmpty = 3

const mints = [program.devnet.usdc, ...Object.values(program.markets).map(({ mint }) => mint)]

interface Connected {
  wallet: TradingWallet
  account: WalletAccount
  at: program.Addresses
}

export function devnetVault(gate: string): Vault {
  let connected: Connected | undefined
  let account: Account
  let trader: Address | undefined
  let opened = false
  // Opened, with a token account for every market.
  let complete = false
  // The vault's token accounts, and what emptying each of them takes.
  let leftover: { mint: Address; make: boolean; empty: boolean }[] = []
  let last: Sent | undefined

  const usable = () =>
    getWallets()
      .get()
      .filter(
        (wallet): wallet is TradingWallet =>
          wallet.chains.includes(devnetChain) &&
          signing in wallet.features &&
          'standard:connect' in wallet.features,
      )

  async function ask<T>(path: string, content: object): Promise<T> {
    const response = await reach(gate + path, { method: 'POST', body: JSON.stringify(content) })
    const answer = (await response.json()) as T & { error?: string }
    // Only a 400 says that nothing was sent.
    if (response.status === 400) throw new Stopped('failed', answer.error)
    if (!response.ok) throw new Unreachable('Trading is down for a moment.')
    return answer
  }

  // What it takes for an account of this many bytes to exist.
  const rent = (bytes: number) => rpc<number>('getMinimumBalanceForRentExemption', bytes)
  const rents = fresh(Infinity, () => Promise.all([rent(0), rent(tokenSize), rent(program.vaultSize)]))

  // Read the vault, what it holds and what is in the wallet.
  async function refresh() {
    const { at } = connected!
    const symbols = keys(program.markets)
    const mine = await Promise.all(mints.map((mint) => program.tokenAccount(at.owner, mint)))
    const vaults = await Promise.all(mints.map((mint) => program.tokenAccount(at.vault, mint)))
    const [{ value }, [least, tokenRent, vaultRent]] = await Promise.all([
      rpc<{ value: Stored[] }>(
        'getMultipleAccounts',
        [at.vault, at.owner, ...[...mine, ...vaults].map(([key]) => key)],
        { encoding: 'base64', ...whenFinal },
      ),
      rents(),
    ])
    const [vault, owner, ...tokens] = value
    const own = tokens.slice(0, mints.length)
    const kept = tokens.slice(mints.length)
    const amount = (found: Stored) =>
      found ? Number(new DataView(fromBase64(found.data[0]).buffer).getBigUint64(64, true)) : 0
    const state =
      vault?.owner === program.devnet.program ? program.readVault(fromBase64(vault.data[0])) : undefined
    opened = !!state
    complete = opened && kept.every(Boolean)
    trader = state && (await tradingKey(state.tradingKey)) ? state.tradingKey : undefined
    const held: Account['held'] = {}
    symbols.forEach((symbol, i) => {
      const units = amount(kept[i + 1]) / 10 ** program.markets[symbol]!.decimals
      if (units) held[symbol] = units
    })
    const missing = kept.filter((found) => !found).length
    const opening = complete ? 0 : (await openAccounts()).length * signatureFee + missing * tokenRent
    const receiving = own[0] ? 0 : tokenRent

    // Emptying a token account needs one of the wallet's own to send to. One made only for that is closed again.
    leftover = mints.flatMap((mint, i) =>
      kept[i] ? [{ mint, make: !own[i], empty: !amount(kept[i]) }] : [],
    )
    const closing = opened ? (await closeAccounts()).length * signatureFee : 0
    const lent = [vault, ...kept].reduce((sum, found) => sum + (found?.lamports ?? 0), 0)
    const spent = leftover.filter(({ make, empty }) => make && !empty).length * tokenRent

    account = {
      wallet: amount(own[0]) / millionths,
      cash: amount(kept[0]) / millionths,
      held,
      // A key from another browser is no use in this one.
      until: trader ? state!.until : 0,
      // An account may be emptied, but not left with less than its own rent.
      sol: Math.max(0, (owner?.lamports ?? 0) - least),
      costs: {
        turnOn: opening + (opened ? 0 : vaultRent) + signatureFee,
        fund: receiving + signatureFee,
        add: opening + signatureFee,
        withdraw: opening + receiving + signatureFee,
        // The first account made is paid for before any rent comes back.
        close: closing + (leftover[0]?.make ? tokenRent : 0),
      },
      refund: opened ? lent - spent - closing : 0,
    }
    return account
  }

  // Build what the wallet will sign and pay for. A group can take all the computing Solana allows, and with no
  // priority fee that costs nothing extra.
  const build = (instructions: Instruction[], latest: Latest) =>
    buildTransaction(instructions, [], {
      priorityFee: 0n,
      computeUnitLimit: 1400000,
      feePayer: connected!.at.owner,
      latest: lifetime(latest),
    })

  // Have the wallet approve everything at once, then send it in order.
  async function approve(groups: Instruction[][], step: Step) {
    const { wallet, account: signer } = connected!
    const latest = await latestBlock()
    const unsigned = await Promise.all(groups.map((instructions) => build(instructions, latest)))
    const signed = await wallet.features[signing].signTransaction(
      ...unsigned.map((transaction) => ({ account: signer, chain: devnetChain, transaction }) as const),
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
      await rpc('sendTransaction', toBase64(wire), {
        encoding: 'base64',
        preflightCommitment: 'confirmed',
      })
      if (!(await settled(last))) throw new Stopped('failed')
    }
  }

  // Send one instruction that the trading key signs and Wyklo pays for.
  async function sponsored(make: (key: Address) => Instruction | Promise<Instruction>, step: Step) {
    const signer = trader && (await tradingKey(trader))
    if (!signer) throw new Stopped('failed', 'Turn on instant trading again.')
    const [payer, instruction, latest] = await Promise.all([feeWallet(), make(signer.address), block()])
    const transaction = await buildTransaction([instruction], [signer], {
      feePayer: payer,
      latest: lifetime(latest),
    })
    // Two equal orders with one blockhash would be the same transaction, and only the first would count.
    block = fresh(blockAge, latestBlock)
    const of = getBase58Decoder().decode(
      getTransactionDecoder().decode(transaction).signatures[signer.address]!,
    )
    last = { latest, signature: { of, by: signer.address } }
    step.sent()
    // The gate answers once the order is final.
    const { signature, landed } = await ask<{ signature: string; landed?: boolean }>('/send', {
      transaction: toBase64(transaction),
    })
    last = { latest, signature }
    if (!(landed ?? (await settled(last)))) throw new Stopped('failed')
  }
  const feeWallet = fresh(Infinity, async () => {
    const response = await reach(gate + '/wallet')
    if (!response.ok) throw Error('No fee wallet')
    return ((await response.json()) as { feeWallet: Address }).feeWallet
  })
  let block = fresh(blockAge, latestBlock)
  const prices = priceBook((symbol) => ask('/prices', { symbol }))
  // Get ready for an order, for as long as one seems likely.
  let likely: { symbol: Ticker; until: number } | undefined
  async function keepReady() {
    for (;;) {
      if (!likely || Date.now() > likely.until || document.visibilityState !== 'visible') break
      await Promise.all([prices.renew(likely.symbol), block(), feeWallet()]).catch(() => wait(1500))
      await wait(500)
    }
    likely = undefined
  }

  // Approve a new trading key. The first time this opens the vault, which needs its rent.
  async function allow() {
    const { at } = connected!
    const key = await newTradingKey()
    const until = Math.floor(Date.now() / 1000) + sessionSeconds
    const approval = program.approve(at, key, until, sessionLimits)
    if (opened) return [approval]
    const [, , vaultRent] = await rents()
    return [program.sendSol(at.owner, at.vault, vaultRent), approval]
  }

  // Put parts in as few transactions as they fit.
  async function pack(parts: Part[]) {
    const { owner } = connected!.at
    async function fits({ instructions, calls }: Part) {
      const named = instructions.flatMap(({ programAddress, accounts = [] }) => [
        programAddress,
        ...accounts.map((meta) => meta.address),
      ])
      if (calls > maxCalls || new Set([owner, ...named]).size > maxAccounts) return false
      const wire = await build(instructions, { blockhash: owner, lastValidBlockHeight: 0 })
      return wire.length <= maxSize
    }
    const groups: Part[] = []
    for (const part of parts) {
      const group = groups.at(-1)
      const both = group && {
        instructions: [...group.instructions, ...part.instructions],
        calls: group.calls + part.calls,
      }
      if (both && (await fits(both))) groups[groups.length - 1] = both
      else groups.push(part)
    }
    return groups.map(({ instructions }) => instructions)
  }
  // A token account for every market.
  async function openAccounts() {
    const { at } = connected!
    return pack(
      await Promise.all(
        mints.map(async (mint) => ({
          instructions: [await program.openTokenAccount(at.owner, at.vault, mint)],
          calls: callsToOpen,
        })),
      ),
    )
  }
  // Send whatever is left to the wallet and close every token account, then the vault. If it stops halfway, the
  // vault is still open and closing it again finishes the job.
  async function closeAccounts() {
    const { at } = connected!
    const parts = leftover.map(async ({ mint, make, empty }) => ({
      instructions: [
        ...(make ? [await program.openTokenAccount(at.owner, at.owner, mint)] : []),
        await program.withdraw(at, mint, program.everything),
        ...(make && empty ? [await program.closeTokenAccount(at.owner, mint)] : []),
      ],
      calls: callsToEmpty + (make ? callsToOpen : 0) + (make && empty ? 1 : 0),
    }))
    return pack([...(await Promise.all(parts)), { instructions: [program.close(at)], calls: 1 }])
  }

  async function change(instructions: Instruction[], step: Step) {
    // The first time, open its token accounts too. It all fits in one approval.
    const groups = complete ? [] : await openAccounts()
    await approve([...groups, instructions], step)
    return refresh()
  }

  return {
    label: 'Devnet',
    wallets: () => usable().map(({ name }) => name),
    async connect(name, silent) {
      const wallet = usable().find((found) => found.name === name)
      if (!wallet) throw Error('Wallet not found')
      if (!signsV1(wallet)) throw new Stopped('failed', needsV1)
      const { accounts } = await wallet.features['standard:connect'].connect({ silent })
      const chosen = accounts[0] ?? wallet.accounts[0]
      if (!chosen) throw Error('No account')
      connected = { wallet, account: chosen, at: await program.addresses(address(chosen.address)) }
      return refresh()
    },
    read: refresh,
    address: () => connected!.at.vault,
    async fund(step) {
      const { owner } = connected!.at
      const { usdc } = program.devnet
      const instructions = await Promise.all([
        program.openTokenAccount(owner, owner, usdc),
        program.mintTestTokens(owner, usdc, BigInt(testMoney * millionths)),
      ])
      await approve([instructions], step)
      return refresh()
    },
    async add(dollars, step) {
      return change(
        [await program.deposit(connected!.at, BigInt(Math.round(dollars * millionths)))],
        step,
      )
    },
    async withdraw(dollars, step) {
      const { at } = connected!
      const { usdc } = program.devnet
      const amount = BigInt(Math.round(dollars * millionths))
      return change(
        [
          await program.openTokenAccount(at.owner, at.owner, usdc),
          await program.withdraw(at, usdc, amount),
        ],
        step,
      )
    },
    turnOn: async (step) => change(await allow(), step),
    async turnOff(step) {
      const key = trader
      await sponsored((signer) => program.revoke(connected!.at, signer), step)
      if (key) await forgetTradingKey(key)
      return refresh()
    },
    async close(step) {
      const key = trader
      await approve(await closeAccounts(), step)
      if (key) await forgetTradingKey(key)
      return refresh()
    },
    prepare(symbol) {
      if (!trader || !program.markets[symbol]) return
      const running = likely
      likely = { symbol, until: Date.now() + likelyFor }
      if (!running) void keepReady()
    },
    async trade({ symbol, buy, dollars, all }, step) {
      const market = program.markets[symbol]
      if (!market) throw new Stopped('failed', 'Instant trading doesn’t cover ' + symbol + ' yet.')
      const { dollars: price, accounts } = await prices.get(symbol)
      const scale = 10 ** market.decimals
      const owned = Math.round((account.held[symbol] ?? 0) * scale)
      const asked = Math.floor((dollars / price) * scale)
      const units = buy ? asked : all ? owned : Math.min(asked, owned)
      const cash = buy
        ? Math.round(dollars * millionths)
        : Math.floor((units / scale) * price * millionths)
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
