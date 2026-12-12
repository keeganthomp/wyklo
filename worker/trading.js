import { getTransactionDecoder } from '@solana/transactions'
import { getBase58Encoder, getBase58Decoder } from '@solana/codecs-strings'
import { assets, usdc } from '../src/assets.js'

const base58 = getBase58Encoder(),
  encode = getBase58Decoder(),
  decoder = getTransactionDecoder()
const validAddress = (v) => typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)
const validId = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(v)
const hash = async (value) =>
  encode.decode(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        typeof value === 'string' ? new TextEncoder().encode(value) : value,
      ),
    ),
  )
function requireInput(ok) {
  if (!ok) throw new Response('Invalid request', { status: 400 })
}
const headers = { 'Content-Type': 'application/json' }
async function upstream(url, body, extra = {}, timeout = 12000) {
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
export async function rpc(env, { method, address, signature }) {
  const opts = { commitment: 'confirmed' }
  let params
  if (method === 'getSignatureStatuses') {
    requireInput(typeof signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature))
    params = [[signature], { searchTransactionHistory: true }]
  } else {
    requireInput(validAddress(address))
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
  const response = await upstream(env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  })
  if (!response.result) throw new Response(null, { status: 502 })
  return response.result
}

export async function claim(db, { id, request, message, fingerprint, started }, now = Date.now()) {
  // This conditional insert is the only path to dispatch. Never retry an ambiguous write.
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO intents(id,request,message,fingerprint,created)
    SELECT ?,?,?,?,? WHERE NOT EXISTS (
      SELECT 1 FROM intents WHERE fingerprint=? AND created>? AND (completed IS NULL OR completed>?)
    )`,
    )
    .bind(
      id,
      request,
      message,
      fingerprint,
      now,
      fingerprint,
      now - 180000,
      Math.min(now - 3000, Number.isSafeInteger(started) ? started : now),
    )
    .run()
  return result.meta.changes === 1
}

async function signed(body) {
  const { taker, signedTransaction, requestId, intent, symbol, buy, cents, target = 0 } = body
  requireInput(
    validAddress(taker) &&
      validId(requestId) &&
      validId(intent) &&
      Object.hasOwn(assets, symbol) &&
      typeof buy === 'boolean' &&
      Number.isSafeInteger(cents) &&
      cents > 0 &&
      Number.isFinite(target) &&
      target >= 0,
  )
  requireInput((body.op === 'market' && target === 0) || (body.op !== 'market' && target > 0))
  requireInput(typeof signedTransaction === 'string' && signedTransaction.length <= 1644)
  const tx = decoder.decode(Uint8Array.from(atob(signedTransaction), (c) => c.charCodeAt(0)))
  const key = await crypto.subtle.importKey('raw', base58.encode(taker), 'Ed25519', false, ['verify'])
  requireInput(
    tx.signatures[taker] &&
      (await crypto.subtle.verify('Ed25519', key, tx.signatures[taker], tx.messageBytes)),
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
    signature: payer && encode.decode(payer),
  }
}
const jupiter = 'https://api.jup.ag/'
export async function trade(env, body, auth, ctx) {
  const { DB } = env
  const { op, intent, requestId, signedTransaction, lastValidBlockHeight } = body
  if (op === 'rpc') return rpc(env, body)
  if (op === 'status') {
    requireInput(validId(intent))
    const row = await DB.prepare('SELECT completed, signature FROM intents WHERE id=?')
      .bind(await hash(intent))
      .first()
    return { confirmed: !!row?.completed, signature: row?.signature }
  }
  const key = env.JUPITER_API_KEY ? { 'x-api-key': env.JUPITER_API_KEY } : {}
  if (op === 'trigger') {
    const { path, data } = body
    requireInput(
      typeof path === 'string' &&
        /^(auth\/(challenge|verify)|vault(\/register)?|deposit\/craft|orders\/history\?state=active&limit=100|orders\/price\/cancel\/[a-zA-Z0-9_-]{8,128})$/.test(
          path,
        ),
    )
    if (!path.startsWith('auth/')) {
      requireInput(auth?.startsWith('Bearer '))
      key.Authorization = auth
    }
    const result = await upstream(jupiter + 'trigger/v2/' + path, data, key)
    if (path === 'auth/verify') return { accessToken: result.accessToken, expiresAt: result.expiresAt }
    return result
  }
  requireInput(['market', 'price', 'cancel'].includes(op))
  const record = await signed(body)
  let url = 'swap/v2/execute',
    payload = { requestId, signedTransaction, lastValidBlockHeight }
  if (op !== 'market') {
    requireInput(auth?.startsWith('Bearer '))
    key.Authorization = auth
    url = 'trigger/v2/orders/price'
    if (op === 'cancel') {
      requireInput(validId(body.orderId))
      url += '/confirm-cancel/' + body.orderId
      payload = { cancelRequestId: requestId, signedTransaction }
    } else {
      const { terms, buy, symbol } = body
      const { mint } = assets[symbol]
      requireInput(
        terms?.userPubkey === body.taker &&
          terms.triggerPriceUsd === body.target &&
          terms.orderType === 'single' &&
          terms.inputMint === (buy ? usdc : mint) &&
          terms.outputMint === (buy ? mint : usdc) &&
          terms.triggerMint === mint &&
          terms.triggerCondition === (buy ? 'below' : 'above') &&
          terms.slippageBps === 50 &&
          /^[1-9]\d{0,19}$/.test(terms.inputAmount),
      )
      payload = { ...terms, depositRequestId: requestId, depositSignedTx: signedTransaction }
    }
  }
  if (!(await claim(DB, record))) return { blocked: true }
  const operation = settle(DB, record, op, url, payload, key, ctx)
  // Continue saving the receipt if the mobile browser goes to sleep.
  if (ctx) ctx.waitUntil(operation.catch(() => {}))
  return operation
}
async function settle(DB, record, op, url, payload, key, ctx) {
  const result = await upstream(jupiter + url, payload, key, 40000)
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
        .bind(Date.now() - 7 * 86400000)
        .run(),
    )
  const { totalInputAmount, totalOutputAmount, inputAmountResult, outputAmountResult } = result
  return {
    status: 'Success',
    code: 0,
    signature,
    totalInputAmount,
    totalOutputAmount,
    inputAmountResult,
    outputAmountResult,
  }
}
