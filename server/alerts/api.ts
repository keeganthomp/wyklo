import { ECDH } from 'node:crypto'
import { isObject } from '../../src/shared/checks.ts'
import { sha256 } from '../shared/hash.ts'
import { areRemoteRules, type AlertRule, type AlertSync } from '../../src/shared/alert.ts'
import { isTime } from '../../src/market/timeline.ts'
import { closedAlerts } from '../../src/shared/limits.ts'
import { allowances, deadlines } from '../shared/allowances.ts'
import { slowDown } from '../rooms/rules.ts'
import { isJson, readJson } from '../shared/json.ts'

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
  sync(device: string, request: SyncRequest, admit?: () => void): Promise<AlertSync>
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
  if (!isObject(input)) return false
  const { keys, endpoint, expirationTime } = input as Subscription
  return (
    Object.keys(input).length === (expirationTime === undefined ? 2 : 3) &&
    typeof endpoint === 'string' &&
    endpoint.length <= 2048 &&
    endpoints.some((pattern) => pattern.test(endpoint)) &&
    (expirationTime == null || (isTime(expirationTime) && expirationTime > Date.now())) &&
    isObject(keys) &&
    Object.keys(keys).length === 2 &&
    encoded(keys.auth, 16) &&
    publicKey(keys.p256dh)
  )
}

function valid(input: unknown): input is SyncRequest {
  if (!isObject(input) || Object.keys(input).length !== 4) return false
  const { op, revision, rules, subscription } = input as SyncRequest
  return (
    op === 'sync' &&
    Number.isSafeInteger(revision) &&
    revision >= 0 &&
    areRemoteRules(rules) &&
    isSubscription(subscription)
  )
}

// The public key only enables subscription management. The private signing key
// and provider credentials belong to the separate, private evaluator.
export function alertApi(key: string, open: () => Promise<Store>) {
  if (!publicKey(key)) throw Error('Invalid Web Push public key.')
  const limits = deadlines(4096)
  const take = allowances(4096)
  return {
    key,
    async handle(request: Request, network: string) {
      const headers = request.headers
      const site = headers.get('sec-fetch-site')
      if (headers.get('origin') !== new URL(request.url).origin || (site && site !== 'same-origin'))
        return new Response(null, { status: 403 })
      if (request.method !== 'POST') return new Response(null, { status: 405 })
      if (!isJson(headers)) return new Response(null, { status: 415 })
      const token = /^Bearer ([\w-]{43})$/.exec(headers.get('authorization') ?? '')?.[1]
      if (!encoded(token, 32)) return new Response(null, { status: 403 })
      const device = sha256(token).toString('hex')
      const now = Date.now()
      const next = limits.next(device, now)
      if (next > now + 7000) return new Response(null, { status: 429, headers: { 'retry-after': '1' } })
      limits.set(device, next + 1000)
      try {
        const body = await readJson(request, 8192)
        if (isObject(body) && 'op' in body && body.op === 'remove' && Object.keys(body).length === 1) {
          await (await open()).remove(device)
          return Response.json({ ok: true })
        }
        if (!valid(body)) return new Response(null, { status: 400 })
        // Storage can try again, but one browser only ever counts once.
        let admitted = false
        function admit() {
          const wait = admitted ? 0 : take(network, closedAlerts.network)
          if (wait > 0) slowDown(wait)
          admitted = true
        }
        return Response.json(await (await open()).sync(device, body, admit))
      } catch (error) {
        return error instanceof Response ? error : new Response(null, { status: 503 })
      }
    },
  }
}
