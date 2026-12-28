// The real vault, real Kora and a local Solana. Each attack goes to Kora directly, as if sponsor.ts had let it
// through, and then the ones sponsor.ts exists for go to it.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  AccountRole,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  partiallySignTransactionWithSigners,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Base64EncodedWireTransaction,
  type Instruction,
} from '@solana/kit'
import { KoraClient } from '@solana/kora'
import { Refused, sponsor, type Sponsor } from '../sponsor.ts'
import { Chain, DOLLAR, newAddress, newSigner, SOL, startKora, SYSTEM, type Vault } from './chain.ts'

/** The vault's own error, as in programs/vault/Vault/Errors.lean. */
const TOO_LITTLE_RECEIVED = /custom program error: 0xc/

let chain: Chain
let kora: Awaited<ReturnType<typeof startKora>>
let client: KoraClient
let wyklo: Sponsor
let vault: Vault

before(async () => {
  chain = await Chain.start()
  kora = await startKora(chain)
  chain.surfnet.fundSol(kora.feeWallet, 1_000_000_000)
  client = new KoraClient({ rpcUrl: kora.url, apiKey: kora.apiKey, hmacSecret: kora.hmacSecret })
  const seen = new Set<string>()
  const claim = async (id: string) => !seen.has(id) && Boolean(seen.add(id))
  wyklo = { kora: client, rpc: chain.rpc, vaultProgram: chain.program, feeWallet: kora.feeWallet, claim }
  vault = await chain.openVault()
})

after(() => {
  kora?.stop()
  chain?.surfnet.stop()
})

const buy = (amount = 10 * DOLLAR, options = {}) => chain.buy(vault, amount, options)
const build = (instructions: Instruction[], options = {}, signers = [vault.trader]) =>
  chain.build(instructions, signers, { feePayer: kora.feeWallet, ...options })
const direct = (transaction: string, user_id: string = vault.address) =>
  client.signAndSendTransaction({ transaction, user_id })

/** A trade in a format from before version 1, which nothing in Wyklo builds. */
async function old(version: 0 | 'legacy') {
  const { value: latest } = await chain.rpc.getLatestBlockhash().send()
  const message = pipe(
    createTransactionMessage({ version }),
    (empty) => setTransactionMessageFeePayer(kora.feeWallet, empty),
    (paid) => setTransactionMessageLifetimeUsingBlockhash(latest, paid),
    (timed) => appendTransactionMessageInstructions([buy()], timed),
  )
  return getBase64EncodedWireTransaction(
    await partiallySignTransactionWithSigners([vault.trader], compileTransaction(message)),
  )
}

/** Nothing was signed: the fee wallet has exactly what it had. */
async function refusedByKora(transaction: string, reason: RegExp) {
  const before = await chain.balance(kora.feeWallet)
  await assert.rejects(direct(transaction), reason)
  assert.equal(await chain.balance(kora.feeWallet), before)
}
const refused = (transaction: string, reason: RegExp) =>
  assert.rejects(
    sponsor(wyklo, transaction),
    (error: Error) => error instanceof Refused && reason.test(error.message),
  )
/** Send `lamports` from `from` to the vault. */
const transfer = (from: Address, lamports: bigint): Instruction => {
  const data = Buffer.alloc(12)
  data.writeUInt32LE(2)
  data.writeBigUInt64LE(lamports, 4)
  const accounts = [
    { address: from, role: AccountRole.WRITABLE_SIGNER },
    { address: vault.address, role: AccountRole.WRITABLE },
  ]
  return { programAddress: SYSTEM, accounts, data }
}

test('a trade too large for the old transaction format lands, and only the fee is paid', async () => {
  chain.publishPrices()
  const extra = await Promise.all(
    Array.from({ length: 36 }, async () => ({
      address: await newAddress(),
      role: AccountRole.READONLY,
    })),
  )
  const transaction = await build([buy(10 * DOLLAR, { extra })])
  assert.ok(getBase64Encoder().encode(transaction).length > 1_232)
  const [fees, usdc, sol] = await Promise.all([
    chain.balance(kora.feeWallet),
    chain.tokens(vault.usdc),
    chain.tokens(vault.token),
  ])
  await sponsor(wyklo, transaction)
  assert.equal(await chain.balance(kora.feeWallet), fees - 15_000n)
  assert.equal(await chain.tokens(vault.usdc), usdc - 10_000_000n)
  assert.equal(await chain.tokens(vault.token), sol + 100_000_000n)
})

test('Kora will not let anything take from the fee wallet', async () => {
  await refusedByKora(await build([transfer(kora.feeWallet, 1_000_000n)], {}, []), /required programs/)
  await refusedByKora(await build([buy(), transfer(kora.feeWallet, 1_000_000n)]), /System Transfer/)
})

test('a trade route cannot spend from the fee wallet', async () => {
  const extra = [
    { address: SYSTEM, role: AccountRole.READONLY },
    { address: kora.feeWallet, role: AccountRole.WRITABLE_SIGNER },
    { address: chain.payer.address, role: AccountRole.WRITABLE },
  ]
  const { data } = transfer(kora.feeWallet, 1_000_000n)
  // The System program, with the fee wallet writable and signing, and whoever gets its SOL.
  const calls = [7, 2, data!.length, 8, 3, 9, 1, ...data!]
  await refusedByKora(await build([buy(10 * DOLLAR, { extra, calls })]), /unauthorized signer/)
})

test('Kora will not pay when nothing is traded', async () => {
  const from = await newSigner()
  await refusedByKora(await build([transfer(from.address, 0n)], {}, [from]), /required programs/)
})

test('Kora will not pay an inflated priority fee', async () => {
  await refusedByKora(await build([buy()], { priorityFee: 200_001n }), /Priority fee/)
})

test('Kora takes no transactions from before version 0', async () => {
  await refusedByKora(await old('legacy'), /version/)
})

test('Kora will not pay for a trade that would fail', async () => {
  await refusedByKora(await build([buy(10 * DOLLAR, { minimumOut: 10 ** 12 })]), TOO_LITTLE_RECEIVED)
  await refusedByKora(await build([buy(5_000 * DOLLAR)]), /simulation failed/)
})

test('Kora will not pay for extra signatures or a missing one', async () => {
  const extra = await newSigner()
  await refusedByKora(
    await build([buy(), transfer(extra.address, 0n)], {}, [vault.trader, extra]),
    /signatures/i,
  )
  await refusedByKora(await build([buy()], {}, []), /required signatures/)
})

test('Kora only answers Wyklo', async () => {
  const transaction = await build([buy()])
  for (const keys of [{}, { apiKey: kora.apiKey }, { apiKey: 'wrong', hmacSecret: kora.hmacSecret }]) {
    const stranger = new KoraClient({ rpcUrl: kora.url, ...keys })
    await assert.rejects(stranger.signAndSendTransaction({ transaction, user_id: vault.address }))
  }
})

test('Kora signs for an order from a wallet, and opens the account it needs but nothing more', async () => {
  const person = await chain.openWallet()
  const { address: user_id } = person.owner
  const sign = async (instructions: Instruction[], signers = [person.owner]) =>
    client.signTransaction({ transaction: await build(instructions, {}, signers), user_id })
  const open = (owner = user_id, mint = SOL) => chain.openAccount(kora.feeWallet, owner, mint)
  const order = chain.order(person, 10 * DOLLAR)

  const { signed_transaction } = await sign([await open(), order])
  const before = await chain.balance(kora.feeWallet)
  await chain.rpc
    .sendTransaction(signed_transaction as Base64EncodedWireTransaction, { encoding: 'base64' })
    .send()
  const spent = before - (await chain.balance(kora.feeWallet))
  assert.ok(spent > 10_000n && spent <= 1_100_000n, `${spent}`)
  assert.equal(await chain.tokens(person.token), 100_000_000n)

  const strangers = await Promise.all([newAddress(), newAddress()])
  const more = await Promise.all(strangers.map((owner) => open(owner)))
  await assert.rejects(sign([...more, order]), /exceeds maximum/)
  await assert.rejects(sign(more.slice(0, 1)), /required programs/)
  await assert.rejects(sign([order, transfer(kora.feeWallet, 1n)]), /System Transfer/)
  // Handing the fee wallet to the exchange lets it spend, so the exchange may not even see it.
  const seen = {
    ...order,
    accounts: [...order.accounts!, { address: kora.feeWallet, role: AccountRole.READONLY }],
  }
  await assert.rejects(sign([seen]), /Fee payer participates/)
})

test('a trade copied from the chain cannot be sent again to use up free trades', async () => {
  chain.publishPrices()
  const transaction = await build([buy(7 * DOLLAR)])
  await sponsor(wyklo, transaction)
  await refused(transaction, /Already sent/)
})

test('the sponsor pays only for one trade or log out', async () => {
  await refused('AAAA', /Not a transaction/)
  await refused(await build([buy(), buy()]), /one instruction/)
  await refused(await build([transfer(kora.feeWallet, 1_000_000n)], {}, []), /Only vault/)
  await refused(await build([{ ...buy(), data: Uint8Array.of(2, ...new Uint8Array(9)) }]), /Only trades/)
  await refused(await old(0), /version 1/)
  await refused(await build([buy()], { feePayer: await newAddress() }), /fee wallet must pay/)
  const extra = [{ address: kora.feeWallet, role: AccountRole.WRITABLE_SIGNER }]
  await refused(await build([buy(10 * DOLLAR, { extra })]), /only pays the fee/)
})

test('the sponsor will not pay for tiny trades', async () => {
  await refused(await build([buy(DOLLAR - 1)]), /Only trades/)
  const sale = chain.swap(vault, 'sell', 10 ** 9, DOLLAR - 1, [], [])
  await refused(await build([sale]), /Only trades/)
})

test('nobody can use up a vault’s free trades but its own trading key', async () => {
  const stranger = await newSigner()
  const forged = chain.buy({ ...vault, trader: stranger }, 10 * DOLLAR)
  await refused(await build([forged], {}, [stranger]), /Another device took over/)
  await refused(await build([buy()], {}, []), /must sign/)
  const nowhere = chain.buy({ ...vault, address: await newAddress() }, 10 * DOLLAR)
  await refused(await build([nowhere]), /Not a vault/)
})

test('logging out is free, and then nothing is', async () => {
  const other = await chain.openVault()
  const revoke: Instruction = {
    programAddress: chain.program,
    accounts: [
      { address: other.trader.address, role: AccountRole.READONLY_SIGNER },
      { address: other.address, role: AccountRole.WRITABLE },
    ],
    data: Uint8Array.of(1),
  }
  await sponsor(wyklo, await build([revoke], {}, [other.trader]))
  await refused(await build([revoke], { priorityFee: 1n }, [other.trader]), /Another device took over/)
})

test('free trades run out per vault, and one vault’s do not affect another’s', async () => {
  const limited = await startKora(chain, { tradesPerDay: 2 })
  chain.surfnet.fundSol(limited.feeWallet, 1_000_000_000)
  try {
    const keys = { rpcUrl: limited.url, apiKey: limited.apiKey, hmacSecret: limited.hmacSecret }
    const own = { ...wyklo, kora: new KoraClient(keys), feeWallet: limited.feeWallet }
    const [first, second] = await Promise.all([chain.openVault(), chain.openVault()])
    const trade = async (from: Vault, amount: number) => {
      chain.publishPrices()
      const options = { feePayer: limited.feeWallet }
      return sponsor(own, await chain.build([chain.buy(from, amount)], [from.trader], options))
    }
    await trade(first, 2 * DOLLAR)
    await trade(first, 3 * DOLLAR)
    await assert.rejects(trade(first, 4 * DOLLAR), /limit/i)
    await trade(second, 2 * DOLLAR)
  } finally {
    limited.stop()
  }
})
