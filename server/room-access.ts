import { createHmac, createSecretKey, timingSafeEqual } from 'node:crypto'
import { dayMs } from '../src/market/timeline.ts'
import { hasKey } from '../src/shared/keys.ts'
import { isUuid } from '../src/shared/checks.ts'
import { deadlines } from './deadlines.ts'
import { sha256 } from './hash.ts'
import { budgets, expired, slowDown, type Input } from './room-rules.ts'

// The store also learns which approved host is creating a room.
type Store = (body: Input, host: string) => Promise<unknown>
const token = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length === 43 &&
  Buffer.from(value, 'base64url').toString('base64url') === value
// Which allowance each request from a seat spends.
const kinds = {
  sync: 'sync',
  chat: 'chat',
  add: 'edit',
  replace: 'edit',
  undo: 'edit',
  clear: 'edit',
  view: 'control',
  access: 'control',
  offer: 'control',
  answer: 'control',
  leave: 'control',
  end: 'control',
} as const

function deny(status = 403): never {
  throw new Response(status === 410 ? expired : 'Room access denied. Check your host code or invite.', {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

// Allocate counters only after authentication. Firestore still enforces quotas
// across replicas. Scale time for rates like 180/s to keep the math integral.
function roomLimits() {
  const limits = deadlines(4096)
  return (key: string, burst: number, interval: number, refill = 1) => {
    const now = Date.now() * refill
    const next = limits.next(key, now)
    const wait = next - now - (burst - 1) * interval
    if (wait > 0) slowDown(wait / refill)
    limits.set(key, next + interval)
  }
}

export function signedRooms(rooms: Store, signingKey: string, hostHashes: string[]) {
  if (!token(signingKey) || !Array.isArray(hostHashes) || !hostHashes.length || !hostHashes.every(token))
    throw Error('Missing or invalid room configuration.')
  const key = createSecretKey(Buffer.from(signingKey, 'base64url'))
  const hosts = hostHashes.map((hash) => Buffer.from(hash, 'base64url'))
  const sign = (message: string) => createHmac('sha256', key).update(message).digest('base64url')
  const matches = (given: unknown, expected: string) =>
    token(given) && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  const take = roomLimits()

  return async (body: Input) => {
    const { hostCode, seatToken, room, ...data } = body
    const { op, secret } = data
    if (!isUuid(secret) || typeof op !== 'string') deny()
    if (op === 'create') {
      if (!token(hostCode) || room !== undefined || seatToken !== undefined) deny()
      const digest = sha256(hostCode)
      let approved = false
      for (const hash of hosts) approved = timingSafeEqual(hash, digest) || approved
      if (!approved) deny()
      const expires = Date.now() + dayMs
      // Key the downstream admission budget by approval, independent of
      // client-supplied network headers, seat secrets and replica affinity.
      const host = 'host-' + digest.toString('hex')
      take(host, ...budgets.create)
      const result = (await rooms(data, host)) as Input
      if (!isUuid(result.room)) throw Error('Invalid room response.')
      const payload = result.room + '.' + expires
      const invite = payload + '.' + sign('invite:' + payload)
      return { ...result, room: invite, seatToken: sign('seat:' + invite + ':' + secret) }
    }
    if (hostCode !== undefined || typeof room !== 'string' || room.length !== 94) deny()
    const [id, expires, signature] = room.split('.')
    if (
      !isUuid(id) ||
      !/^\d{13}$/.test(expires) ||
      !matches(signature, sign('invite:' + id + '.' + expires))
    )
      deny()
    if (Number(expires) <= Date.now()) deny(410)

    // A room link may request a new seat. Subsequent operations also require
    // proof of admission for this exact secret. Firestore checks current rights.
    const proof = sign('seat:' + room + ':' + secret)
    if (op === 'join') {
      if (seatToken !== undefined) deny()
      take('join:' + id, ...budgets.join)
    } else {
      if (!matches(seatToken, proof)) deny()
      if (!hasKey(kinds, op)) deny()
      // A denied request must not spend another member's room capacity.
      const kind = kinds[op]
      const [burst, interval] = budgets[kind]
      take(kind + ':' + sha256(proof).toString('hex'), burst, interval)
    }
    take(id, 180, 1000, 180)
    const result = await rooms({ ...data, room: id }, '')
    return op === 'join' ? { ...(result as Input), seatToken: proof } : result
  }
}

// Validate the keys before listening, but share a single connection attempt only
// after authentication and admission. A failed open may retry on a new request.
export function paperRooms(
  signingKey: string,
  hostHashes: string[],
  open: () => Promise<{ store: Store; close(): Promise<void> }>,
) {
  let pending: ReturnType<typeof open> | undefined
  let stopped = false
  const rooms = signedRooms(
    async (body, host) => {
      if (stopped) throw Error()
      pending ??= open().catch((error) => {
        pending = undefined
        throw error
      })
      const db = await pending
      if (stopped) throw Error()
      return db.store(body, host)
    },
    signingKey,
    hostHashes,
  )
  return {
    rooms,
    async close() {
      if (stopped) return
      stopped = true
      const db = await pending
      await db?.close()
    },
  }
}
