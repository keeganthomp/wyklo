import { createHash, createHmac, createSecretKey, timingSafeEqual } from 'node:crypto'
import { roomGate } from '../worker/room-gate.ts'

type Input = Record<string, unknown>
type Store = (body: Input, client: string) => Promise<unknown>
const day = 86400000
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
const token = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length === 43 &&
  Buffer.from(value, 'base64url').toString('base64url') === value
// Match the independent per-seat budgets in Firestore.
const edit = ['edit', 18, 167] as const
const control = ['control', 24, 250] as const
const mutations = new Map<unknown, readonly [string, number, number]>([
  ['chat', ['chat', 4, 1000]],
  ['add', edit],
  ['replace', edit],
  ['undo', edit],
  ['clear', edit],
  ['view', control],
  ['access', control],
  ['offer', control],
  ['answer', control],
])

function deny(status = 403): never {
  throw new Response(
    status === 410
      ? 'This room has ended or the link has expired.'
      : 'Room access denied. Check your host code or invite.',
    { status, headers: { 'cache-control': 'no-store' } },
  )
}

// Allocate counters only after authentication. Firestore still enforces quotas
// across replicas. Scale time for rates like 180/s to keep the math integral.
function roomLimits() {
  const deadlines = new Map<string, number>()
  return (key: string, burst: number, interval: number, refill = 1) => {
    const now = Date.now() * refill
    const next = Math.max(now, deadlines.get(key) ?? 0)
    const wait = next - now - (burst - 1) * interval
    if (wait > 0)
      throw new Response('Slow down and try again shortly.', {
        status: 429,
        headers: {
          'retry-after': String(Math.ceil(wait / (1000 * refill))),
          'cache-control': 'no-store',
        },
      })
    deadlines.delete(key)
    if (deadlines.size >= 4096) deadlines.delete(deadlines.keys().next().value!)
    deadlines.set(key, next + interval)
  }
}

export function lockedRooms(rooms: Store, signingKey: string, hostHashes: string[]) {
  if (!token(signingKey) || !Array.isArray(hostHashes) || !hostHashes.length || !hostHashes.every(token))
    throw Error('Missing or invalid room configuration.')
  const key = createSecretKey(Buffer.from(signingKey, 'base64url'))
  const hosts = hostHashes.map((hash) => Buffer.from(hash, 'base64url'))
  const sign = (message: string) => createHmac('sha256', key).update(message).digest('base64url')
  const matches = (given: unknown, expected: string) =>
    token(given) && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  const take = roomLimits()

  return async (body: Input, client: string) => {
    const { hostCode, seatToken, room, ...data } = body
    const { op, secret } = data
    if (!uuid(secret) || typeof op !== 'string') deny()
    if (op === 'create') {
      if (!token(hostCode) || room !== undefined || seatToken !== undefined) deny()
      const digest = createHash('sha256').update(hostCode).digest()
      let approved = false
      for (const hash of hosts) approved = timingSafeEqual(hash, digest) || approved
      if (!approved) deny()
      const expires = Date.now() + day
      // Key the downstream admission budget by approval, independent of
      // client-supplied network headers, seat secrets and replica affinity.
      const host = 'host-' + digest.toString('hex')
      take(host, 4, 30000)
      const result = (await rooms(data, host)) as Input
      if (!uuid(result.room)) throw Error('Invalid room response.')
      const payload = result.room + '.' + expires
      const invite = payload + '.' + sign('invite:' + payload)
      return { ...result, room: invite, seatToken: sign('seat:' + invite + ':' + secret) }
    }
    if (hostCode !== undefined || typeof room !== 'string' || room.length !== 94) deny()
    const [id, expires, signature] = room.split('.')
    if (
      !uuid(id) ||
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
      take('join:' + id, 20, 1000)
    } else {
      if (!matches(seatToken, proof)) deny()
      const budget = mutations.get(op)
      if (budget) {
        const [group, burst, interval] = budget
        // A denied mutation must not spend another member's room capacity.
        const seat = createHash('sha256').update(proof).digest('hex')
        take(group + ':' + seat, burst, interval)
      } else if (op !== 'sync' && op !== 'leave' && op !== 'end') deny()
    }
    take(id, 180, 1000, 180)
    const result = await rooms({ ...data, room: id }, client)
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
  const rooms = lockedRooms(
    async (body, client) => {
      const key = mutations.has(body.op) ? 'shared' : await roomGate(client, body)
      if (stopped) throw Error()
      pending ??= open().catch((error) => {
        pending = undefined
        throw error
      })
      const db = await pending
      if (stopped) throw Error()
      return db.store(body, key)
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
