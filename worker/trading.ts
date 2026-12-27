import { getProgramDerivedAddress, address } from '@solana/addresses'
import { rpcUrl, type Trading, type Lifetime } from './env.ts'
import {
  type Balances,
  type OrderState,
  type Receipt,
  type Result,
  isAddress,
} from '../src/trading/contracts.ts'
import { getTransactionDecoder } from '@solana/transactions'
import { getBase58Encoder, getBase58Decoder } from '@solana/codecs-strings'
import { assets, usdc, isTicker, symbols, type Currency } from '../src/market/assets.ts'
import { closedIn } from './regions.ts'
import { type ReadTables, changedTrade } from './guards.ts'
import { fromBase64 } from '../src/shared/bytes.ts'

type Input = Record<string, unknown>
type HeadersMap = Record<string, string>

// The 4,096 bytes a version 1 transaction can hold, in base64.
const maxTransaction = 5464
const base58 = getBase58Encoder()
const encode = getBase58Decoder()
const decoder = getTransactionDecoder()
const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(v)
const hash = async (value: string | ArrayLike<number>) =>
  encode.decode(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value),
      ),
    ),
  )
function requireInput(ok: unknown): asserts ok {
  if (!ok) throw new Response('Invalid request', { status: 400 })
}
function allow(ok: boolean) {
  if (!ok) throw new Response(null, { status: 451 })
}
const headers = { 'Content-Type': 'application/json' }
async function upstream<T>(
  url: string,
  body: unknown,
  extra: HeadersMap = {},
  timeout = 12000,
): Promise<T> {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, ...extra },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  })
  if (!response.ok) throw new Response(null, { status: response.status })
  return response.json()
}
interface Reply<T> {
  result?: T
  error?: { code: number }
}
const ask = <T>(env: Trading, method: string, params: unknown[]) =>
  upstream<Reply<T>>(rpcUrl(env.HELIUS_API_KEY), { jsonrpc: '2.0', id: 1, method, params })
async function rpc<T>(env: Trading, method: string, params: unknown[]): Promise<T> {
  const { result } = await ask<T>(env, method, params)
  if (result === undefined) throw new Response(null, { status: 502 })
  return result
}

// A wallet holds each token in an account made by the program that made the token.
const tokenProgram = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const token2022Program = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const holders = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const currencies: Currency[] = ['USD', ...symbols.filter((s) => s !== 'SOL')]
// What a wallet can trade, in base units. One read, however many other tokens it holds.
async function balances(env: Trading, wallet: unknown): Promise<Balances> {
  requireInput(isAddress(wallet))
  allow(!env.barred(wallet))
  const owner = base58.encode(wallet)
  requireInput(owner.length === 32)
  const accounts = await Promise.all(
    currencies.map(async (currency) => {
      const { mint, token2022 = false } = currency === 'USD' ? { mint: usdc } : assets[currency]
      const program = token2022 ? token2022Program : tokenProgram
      const seeds = [owner, base58.encode(program), base58.encode(mint)]
      return (await getProgramDerivedAddress({ programAddress: holders, seeds }))[0]
    }),
  )
  // Only the eight bytes of each token account that say how much is in it.
  const { value } = await rpc<{ value: ({ lamports: number; data: [string] } | null)[] }>(
    env,
    'getMultipleAccounts',
    [
      [wallet, ...accounts],
      { commitment: 'confirmed', encoding: 'base64', dataSlice: { offset: 64, length: 8 } },
    ],
  )
  const [native, ...tokens] = value
  const held: Balances = { SOL: String(native?.lamports ?? 0) }
  tokens.forEach((token, i) => {
    const amount = token && fromBase64(token.data[0])
    held[currencies[i]] = String(
      amount?.length === 8 ? new DataView(amount.buffer).getBigUint64(0, true) : 0n,
    )
  })
  return held
}

// A lagging node may not have seen an order that landed just in time.
const lateBlocks = 40
// How an order that was sent ended. Only Solana's final word closes one that Jupiter didn't.
async function status(
  env: Trading,
  { intent, signature, lastValidBlockHeight }: Input,
): Promise<OrderState> {
  requireInput(validId(intent))
  const { claims } = env
  const id = await hash(intent)
  const order = await claims.find(id)
  if (order?.signature) return { state: 'confirmed', signature: order.signature }
  const unknown = { state: order ? 'pending' : 'missing' } as const
  if (signature === undefined) return unknown
  requireInput(typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature))
  const limit = Number(lastValidBlockHeight)
  const height = limit > 0 ? await rpc<number>(env, 'getBlockHeight', [{ commitment: 'finalized' }]) : 0
  const { value } = await rpc<{ value: ({ confirmationStatus?: string; err?: unknown } | null)[] }>(
    env,
    'getSignatureStatuses',
    [[signature], { searchTransactionHistory: true }],
  )
  const landed = value?.[0]
  const expired = landed === null && height > limit + lateBlocks
  const final = landed?.confirmationStatus === 'finalized' && landed.err !== undefined
  if (expired || (final && landed.err !== null)) {
    await claims.release(id)
    return { state: 'failed' }
  }
  if (!final) return unknown
  await claims.complete(id, signature)
  return { state: 'confirmed', signature }
}

async function signed(env: Trading, body: Input) {
  const { taker, signedTransaction, transaction, requestId, intent, symbol, buy, cents } = body
  requireInput(
    isAddress(taker) &&
      validId(requestId) &&
      validId(intent) &&
      isTicker(symbol) &&
      typeof buy === 'boolean' &&
      typeof cents === 'number' &&
      Number.isSafeInteger(cents) &&
      cents > 0,
  )
  allow(!env.barred(taker) && !closedIn(env.country).includes(symbol))
  const decode = (wire: unknown) => {
    requireInput(typeof wire === 'string' && wire.length <= maxTransaction)
    return decoder.decode(fromBase64(wire))
  }
  const tx = decode(signedTransaction)
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(base58.encode(taker)),
    'Ed25519',
    false,
    ['verify'],
  )
  const sig = tx.signatures[taker as keyof typeof tx.signatures]
  // The wallet pays for its own order, so its signature is the only one, and names the transaction.
  requireInput(
    sig &&
      Object.keys(tx.signatures).length === 1 &&
      (await crypto.subtle.verify('Ed25519', key, new Uint8Array(sig), new Uint8Array(tx.messageBytes))),
  )
  const [id, request, message, fingerprint] = await Promise.all(
    [intent, requestId, tx.messageBytes, JSON.stringify([taker, symbol, buy, cents])].map(hash),
  )
  const record = {
    id,
    request,
    message,
    fingerprint,
    started: body.started,
    signature: encode.decode(sig),
  }
  // Sent along only when the wallet signed something else.
  const asked = transaction === undefined ? undefined : decode(transaction).messageBytes
  return { record, taker, symbol, buy, asked, message: tx.messageBytes }
}

const tablesFrom =
  (env: Trading): ReadTables =>
  async (addresses) => {
    const { value } = await rpc<{ value: ({ data: [string] } | null)[] }>(env, 'getMultipleAccounts', [
      addresses,
      { commitment: 'confirmed', encoding: 'base64' },
    ])
    return new Map(value.flatMap((v, i) => (v ? [[addresses[i], fromBase64(v.data[0])]] : [])))
  }

const execute = 'https://api.jup.ag/swap/v2/execute'
// Jupiter turned these down before sending anything.
// https://developers.jup.ag/docs/swap/order-and-execute
const refused = [-1, -2, -3, -1002, -1003, -1004, -2002, -2003, -2004]
export async function trade(env: Trading, body: Input, ctx?: Lifetime) {
  const { op, requestId, signedTransaction, lastValidBlockHeight } = body
  if (op === 'closed') return closedIn(env.country)
  if (op === 'balances') return balances(env, body.address)
  if (op === 'status') return status(env, body)
  requireInput(op === 'market')
  const order = await signed(env, body)
  const { record, asked, message } = order
  if (asked) {
    let reason
    try {
      reason = await changedTrade(new Uint8Array(asked), new Uint8Array(message), tablesFrom(env))
    } catch {
      return { status: 'Refused' }
    }
    if (reason) {
      // Says what to look into, and nothing about whose order it was.
      env.report?.('A wallet changed a trade: ' + reason)
      return { status: 'Changed' }
    }
  }
  if (!(await env.claims.claim(record))) return { status: 'Repeated' }
  const operation = asked
    ? land(env, order, signedTransaction)
    : settle(env, record, { requestId, signedTransaction, lastValidBlockHeight })
  // Continue saving the receipt if the mobile browser goes to sleep.
  ctx?.waitUntil(operation.catch(() => {}))
  return operation
}

type Signed = Awaited<ReturnType<typeof signed>>
interface Holding {
  accountIndex: number
  mint: string
  owner?: string
  uiTokenAmount: { amount: string }
}
interface Landed {
  meta: {
    err: unknown
    fee: number
    preBalances: number[]
    postBalances: number[]
    preTokenBalances?: Holding[]
    postTokenBalances?: Holding[]
  }
}
// How much of each side of the trade left or reached the wallet, from Solana's own record.
function amounts({ taker, symbol, buy }: Signed, { meta }: Landed) {
  const before = (meta.preTokenBalances ?? []).filter((h) => h.owner === taker)
  const after = (meta.postTokenBalances ?? []).filter((h) => h.owner === taker)
  const total = (held: Holding[], mint: string) =>
    held.reduce((sum, h) => sum + (h.mint === mint ? BigInt(h.uiTokenAmount.amount) : 0n), 0n)
  const token = (mint: string) => total(after, mint) - total(before, mint)
  // SOL kept in the wallet's token accounts is still its own. The network fee is not part of the trade.
  const native = () =>
    [...new Set([0, ...[...before, ...after].map((h) => h.accountIndex)])].reduce(
      (sum, i) => sum + BigInt(meta.postBalances[i]) - BigInt(meta.preBalances[i]),
      BigInt(meta.fee),
    )
  const asset = symbol === 'SOL' ? native() : token(assets[symbol].mint)
  const [input, output] = buy ? [token(usdc), asset] : [asset, token(usdc)]
  return { totalInputAmount: String(-input), totalOutputAmount: String(output) }
}

const landingMs = 35000
const checkMs = 400
// Solana's nodes try a transaction before passing it on. These say it was never sent.
const unsent = [-32002, -32003, -32602]
// Jupiter only sends the exact transaction it made, so one with a wallet's checks goes to Solana directly.
async function land(env: Trading, order: Signed, wire: unknown): Promise<Result> {
  const { id, signature } = order.record
  const until = Date.now() + landingMs
  const refuse = async (): Promise<Result> => {
    await env.claims.release(id)
    return { status: 'Refused' }
  }
  try {
    const { error } = await ask(env, 'sendTransaction', [
      wire,
      { encoding: 'base64', preflightCommitment: 'processed' },
    ])
    if (error && unsent.includes(error.code)) return refuse()
  } catch (e) {
    if (e instanceof Response && [400, 401, 403, 422, 429].includes(e.status)) return refuse()
    // It may have been sent, so look for it.
  }
  while (Date.now() < until) {
    const { result } = await ask<Landed>(env, 'getTransaction', [
      signature,
      { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 1 },
    ]).catch((): Reply<Landed> => ({}))
    if (result) {
      if (result.meta.err !== null) break
      await env.claims.complete(id, signature)
      return { status: 'Success', signature, ...amounts(order, result) }
    }
    await new Promise((resolve) => setTimeout(resolve, checkMs))
  }
  return { status: 'Unconfirmed' }
}

async function settle(
  { claims, JUPITER_API_KEY }: Trading,
  record: Signed['record'],
  payload: object,
): Promise<Result> {
  const key: HeadersMap = JUPITER_API_KEY ? { 'x-api-key': JUPITER_API_KEY } : {}
  async function refuse(): Promise<Result> {
    await claims.release(record.id)
    return { status: 'Refused' }
  }
  let result
  try {
    result = await upstream<Partial<Receipt> & { code?: number }>(execute, payload, key, 40000)
  } catch (e) {
    // It never accepted the order. Any other failure could have come after sending.
    if (e instanceof Response && [400, 401, 403, 422, 429].includes(e.status)) return refuse()
    throw e
  }
  const { signature, code } = result
  if (result.status !== 'Success' || code !== 0)
    return refused.includes(code!) ? refuse() : { status: 'Unconfirmed' }
  if (signature !== record.signature) throw new Response(null, { status: 502 })
  await claims.complete(record.id, signature)
  const { totalInputAmount, totalOutputAmount, inputAmountResult, outputAmountResult } = result
  return {
    status: 'Success',
    signature,
    totalInputAmount,
    totalOutputAmount,
    inputAmountResult,
    outputAmountResult,
  }
}
