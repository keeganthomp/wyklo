import { type Database, guardedWrite } from './database.ts'
import { rpcUrl, type Env, type Lifetime } from './env.ts'
import {
  type Receipt,
  type TriggerTerms,
  isAddress,
  recoveryWindowMs,
  validTiming,
  triggerSlippageBps,
} from '../src/trading/contracts.ts'
import { getTransactionDecoder } from '@solana/transactions'
import { getBase58Encoder, getBase58Decoder } from '@solana/codecs-strings'
import { assets, usdc, isTicker, validUnits } from '../src/market/assets.ts'
import { dayMs } from '../src/market/timeline.ts'
import { fromBase64 } from '../src/shared/bytes.ts'

type Input = Record<string, unknown>
type HeadersMap = Record<string, string>
interface Claim {
  id: string
  request: string
  message: string
  fingerprint: string
  started: unknown
}
type Settlement = Partial<Receipt> & { id?: string; txSignature?: string; depositConfirmed?: boolean }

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
async function rpc(env: Env, { method, address, signature }: Input) {
  const opts = { commitment: 'confirmed' }
  let params
  if (method === 'getSignatureStatuses') {
    requireInput(typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature))
    params = [[signature], { searchTransactionHistory: true }]
  } else {
    requireInput(isAddress(address))
    requireInput(method === 'getBalance' || method === 'getTokenAccountsByOwner')
    params =
      method === 'getBalance'
        ? [address, opts]
        : [
            address,
            { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' },
            { ...opts, encoding: 'jsonParsed' },
          ]
  }
  const response = await upstream<{ result: unknown }>(rpcUrl(env.HELIUS_API_KEY), {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  })
  if (!response.result) throw new Response(null, { status: 502 })
  return response.result
}

export async function claim(
  db: Database,
  { id, request, message, fingerprint, started }: Claim,
  now = Date.now(),
) {
  // This conditional insert is the only path to dispatch. Never retry an ambiguous write.
  const insert = db
    .prepare(
      `INSERT INTO intents(id,request,message,fingerprint,created)
    SELECT ?,?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM intents WHERE fingerprint=? AND created>? AND (completed IS NULL OR completed>?)
    ) ON CONFLICT DO NOTHING`,
    )
    .bind(
      id,
      request,
      message,
      fingerprint,
      now,
      fingerprint,
      now - recoveryWindowMs,
      Math.min(now - 3000, typeof started === 'number' && Number.isSafeInteger(started) ? started : now),
    )
  const result = await guardedWrite(db, 'intent:' + fingerprint, insert)
  return result.meta.changes === 1
}

async function signed(body: Input) {
  const { taker, signedTransaction, requestId, intent, symbol, buy, cents, target = 0 } = body
  requireInput(
    isAddress(taker) &&
      validId(requestId) &&
      validId(intent) &&
      isTicker(symbol) &&
      !assets[symbol].token2022 &&
      typeof buy === 'boolean' &&
      typeof cents === 'number' &&
      Number.isSafeInteger(cents) &&
      cents > 0 &&
      typeof target === 'number' &&
      Number.isFinite(target) &&
      target >= 0,
  )
  requireInput((body.op === 'market' && target === 0) || (body.op !== 'market' && target > 0))
  requireInput(typeof signedTransaction === 'string' && signedTransaction.length <= maxTransaction)
  const tx = decoder.decode(fromBase64(signedTransaction))
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(base58.encode(taker)),
    'Ed25519',
    false,
    ['verify'],
  )
  const sig = tx.signatures[taker as keyof typeof tx.signatures]
  requireInput(
    sig &&
      (await crypto.subtle.verify('Ed25519', key, new Uint8Array(sig), new Uint8Array(tx.messageBytes))),
  )
  const [id, request, message, fingerprint] = await Promise.all(
    [
      intent,
      requestId,
      tx.messageBytes,
      JSON.stringify([taker, body.op, symbol, buy, cents, target, body.orderId]),
    ].map(hash),
  )
  const payer = Object.values(tx.signatures)[0]
  return {
    id,
    request,
    message,
    fingerprint,
    started: body.started,
    symbol,
    taker,
    signature: payer && encode.decode(payer),
  }
}
const jupiter = 'https://api.jup.ag/'
export async function trade(env: Env, body: Input, auth: string | null, ctx?: Lifetime) {
  const { DB } = env
  const { op, intent, requestId, signedTransaction, lastValidBlockHeight } = body
  if (op === 'rpc') return rpc(env, body)
  if (op === 'status') {
    requireInput(validId(intent))
    const row = await DB.prepare('SELECT completed, signature FROM intents WHERE id=?')
      .bind(await hash(intent))
      .first<{ completed: number | null; signature: string | null }>()
    return { confirmed: !!row?.completed, signature: row?.signature }
  }
  const key: HeadersMap = env.JUPITER_API_KEY ? { 'x-api-key': env.JUPITER_API_KEY } : {}
  if (op === 'trigger') {
    const { path, data } = body
    requireInput(
      typeof path === 'string' &&
        /^(auth\/(challenge|verify)|vault(\/register)?|deposit\/craft|orders\/history\?state=active&limit=100|orders\/price\/cancel\/[a-zA-Z0-9_-]{8,128})$/.test(
          path,
        ),
    )
    if (!path.startsWith('auth/')) {
      requireInput(auth && auth.startsWith('Bearer '))
      key.Authorization = auth
    }
    const result = await upstream<{ accessToken: string; expiresAt: number }>(
      jupiter + 'trigger/v2/' + path,
      data,
      key,
    )
    if (path === 'auth/verify') return { accessToken: result.accessToken, expiresAt: result.expiresAt }
    return result
  }
  requireInput(op === 'market' || op === 'price' || op === 'cancel')
  const received = performance.now()
  const record = await signed(body)
  let url = 'swap/v2/execute'
  let payload: object = { requestId, signedTransaction, lastValidBlockHeight }
  if (op !== 'market') {
    requireInput(auth && auth.startsWith('Bearer '))
    key.Authorization = auth
    url = 'trigger/v2/orders/price'
    if (op === 'cancel') {
      requireInput(validId(body.orderId))
      url += '/confirm-cancel/' + body.orderId
      payload = { cancelRequestId: requestId, signedTransaction }
    } else {
      const { buy } = body
      const { symbol, taker } = record
      const terms = body.terms as Partial<TriggerTerms> | undefined
      const { mint } = assets[symbol]
      requireInput(
        terms?.userPubkey === taker &&
          terms.triggerPriceUsd === body.target &&
          terms.orderType === 'single' &&
          terms.inputMint === (buy ? usdc : mint) &&
          terms.outputMint === (buy ? mint : usdc) &&
          terms.triggerMint === mint &&
          terms.triggerCondition === (buy ? 'below' : 'above') &&
          terms.slippageBps === triggerSlippageBps &&
          validUnits(terms.inputAmount),
      )
      payload = { ...terms, depositRequestId: requestId, depositSignedTx: signedTransaction }
    }
  }
  if (!(await claim(DB, record))) return { blocked: true }
  const operation = settle(DB, record, op, url, payload, key, received, ctx)
  // Continue saving the receipt if the mobile browser goes to sleep.
  if (ctx) ctx.waitUntil(operation.catch(() => {}))
  return operation
}
async function settle(
  DB: Database,
  record: Awaited<ReturnType<typeof signed>>,
  op: string,
  url: string,
  payload: object,
  key: HeadersMap,
  received: number,
  ctx?: Lifetime,
) {
  const submitted = performance.now()
  const result = await upstream<Settlement>(jupiter + url, payload, key, 40000)
  // Jupiter executes and confirms in one request. Only report timings we measured.
  const timing = { submissionMs: submitted - received, confirmationMs: performance.now() - submitted }
  const signature = op === 'market' ? result.signature : result.txSignature
  const success =
    op === 'market'
      ? result.status === 'Success' && result.code === 0
      : result.id && (op === 'cancel' || result.depositConfirmed === true)
  if (!success || !signature || (record.signature && signature !== record.signature))
    throw new Response(null, { status: 502 })
  const finish = DB.prepare('UPDATE intents SET completed=?,signature=? WHERE id=?')
    .bind(Date.now(), signature, record.id)
    .run()
  if (ctx) ctx.waitUntil(Promise.resolve(finish))
  else await finish
  if (ctx && Math.random() < 0.02)
    ctx.waitUntil(
      DB.prepare('DELETE FROM intents WHERE created<?')
        .bind(Date.now() - 7 * dayMs)
        .run(),
    )
  const { totalInputAmount, totalOutputAmount, inputAmountResult, outputAmountResult } = result
  return {
    status: 'Success',
    timing: op === 'market' && validTiming(timing) ? timing : undefined,
    code: 0,
    signature,
    totalInputAmount,
    totalOutputAmount,
    inputAmountResult,
    outputAmountResult,
  }
}
