import { createHash, ECDH } from 'node:crypto'
import {
  isAlertRule,
  maxRemoteRules,
  maxRemoteSales,
  type AlertRule,
  type AlertSync,
} from '../src/shared/alert.ts'

export interface Subscription {
  endpoint: string
  keys: { auth: string; p256dh: string }
  expirationTime?: number | null
}
export interface SyncRequest {
  op: 'sync'
  revision: number
  rules: AlertRule[]
  subscription: Subscription
}
interface Store {
  sync(device: string, request: SyncRequest): Promise<AlertSync>
  remove(device: string): Promise<void>
}

const encoded = (text: unknown, size: number): text is string =>
  typeof text === 'string' &&
  text.length === Math.ceil((size * 4) / 3) &&
  Buffer.from(text, 'base64url').toString('base64url') === text

// Web Push uses uncompressed P-256 public keys. Reject invalid points at admission.
function publicKey(value: unknown): value is string {
  if (!encoded(value, 65)) return false
  const bytes = Buffer.from(value, 'base64url')
  try {
    const point = ECDH.convertKey(bytes, 'prime256v1')
    return bytes[0] === 4 && Buffer.isBuffer(point) && point.equals(bytes)
  } catch {
    return false
  }
}

// Treat endpoints as untrusted outbound destinations. Permit only known browser
// push services and their token routes. No userinfo, alternate ports or redirects.
const endpoints = [
  /^https:\/\/fcm\.googleapis\.com\/(?:fcm\/send|wp)\/[\w:-]{16,}$/,
  /^https:\/\/updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/[\w=-]{16,}$/,
  /^https:\/\/[a-z0-9-]+\.push\.apple\.com\/[\w=-]{16,}$/,
  /^https:\/\/[a-z0-9-]+\.notify\.windows\.com\/w\/\?token=[\w%+=/-]{16,}$/,
]
export function isSubscription(input: unknown): input is Subscription {
  if (!input || typeof input !== 'object') return false
  const { keys, endpoint, expirationTime } = input as Subscription
  return (
    Object.keys(input).length === (expirationTime === undefined ? 2 : 3) &&
    typeof endpoint === 'string' &&
    endpoint.length <= 2048 &&
    endpoints.some((pattern) => pattern.test(endpoint)) &&
    (expirationTime == null ||
      (Number.isSafeInteger(expirationTime) &&
        expirationTime > Date.now() &&
        expirationTime <= 8.64e15)) &&
    !!keys &&
    typeof keys === 'object' &&
    Object.keys(keys).length === 2 &&
    encoded(keys.auth, 16) &&
    publicKey(keys.p256dh)
  )
}

function valid(input: unknown): input is SyncRequest {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 4) return false
  const { op, revision, rules, subscription } = input as SyncRequest
  return (
    op === 'sync' &&
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    Array.isArray(rules) &&
    rules.length <= maxRemoteRules &&
    rules.every(isAlertRule) &&
    new Set(rules.map((rule) => rule.id)).size === rules.length &&
    new Set(rules.filter((r) => r.amount).map((r) => r.s + ':' + r.amount)).size <= maxRemoteSales &&
    isSubscription(subscription)
  )
}

const limit = 8192
async function parse(request: Request) {
  if (Number(request.headers.get('content-length')) > limit) throw new Response(null, { status: 413 })
  if (!request.body) throw new Response(null, { status: 400 })
  const reader = request.body.getReader()
  const bytes = Buffer.allocUnsafe(limit)
  let n = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (n + value.length > limit) throw new Response(null, { status: 413 })
      bytes.set(value, n)
      n += value.length
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, n))) as unknown
  } catch (error) {
    if (error instanceof Response) throw error
    throw new Response(null, { status: 400 })
  } finally {
    reader.releaseLock()
  }
}

// The public key only enables subscription management. The private signing key
// and provider credentials belong to the separate, private evaluator.
export function alertApi(key: string, open: () => Promise<Store>) {
  if (!publicKey(key)) throw Error('Invalid Web Push public key.')
  const limits = new Map<string, number>()
  return {
    key,
    async handle(request: Request) {
      const headers = request.headers
      const site = headers.get('sec-fetch-site')
      if (headers.get('origin') !== new URL(request.url).origin || (site && site !== 'same-origin'))
        return new Response(null, { status: 403 })
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      if (
        !/^application\/json(?:;|$)/i.test(headers.get('content-type') ?? '') ||
        headers.has('content-encoding')
      )
        return new Response(null, { status: 415 })
      const token = /^Bearer ([\w-]{43})$/.exec(headers.get('authorization') ?? '')?.[1]
      if (!encoded(token, 32)) return new Response(null, { status: 403 })
      const device = createHash('sha256').update(token).digest('hex')
      const now = Date.now()
      const next = Math.max(now, limits.get(device) ?? 0)
      if (next > now + 7000) return new Response(null, { status: 429, headers: { 'retry-after': '1' } })
      limits.delete(device)
      if (limits.size >= 512) limits.delete(limits.keys().next().value!)
      limits.set(device, next + 1000)
      try {
        const body = await parse(request)
        if (
          body &&
          typeof body === 'object' &&
          'op' in body &&
          body.op === 'remove' &&
          Object.keys(body).length === 1
        ) {
          await (await open()).remove(device)
          return Response.json({ ok: true })
        }
        if (!valid(body)) return new Response(null, { status: 400 })
        return Response.json(await (await open()).sync(device, body))
      } catch (error) {
        return error instanceof Response ? error : new Response(null, { status: 503 })
      }
    },
  }
}
