import { createHmac, createSecretKey, timingSafeEqual } from 'node:crypto'
import { roomRates, roomTime, type Allowance } from '../src/shared/limits.ts'
import { hasKey } from '../src/shared/keys.ts'
import { isUuid } from '../src/shared/checks.ts'
import { deadlines, payOff, waitFor } from './allowances.ts'
import { sha256 } from './hash.ts'
import { expired, slowDown, type Input } from './room-rules.ts'

// A network is empty when the visitor's address cannot be trusted.
type Store = (body: Input, network: string) => Promise<unknown>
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
  lock: 'control',
  remove: 'control',
  offer: 'control',
  answer: 'control',
  leave: 'control',
  end: 'control',
} as const

const badInvite = 'Room access denied. Check your invite.'
const notOpen = 'New rooms are not open on this server yet.'

function deny(message = badInvite, status = 403): never {
  throw new Response(message, { status, headers: { 'cache-control': 'no-store' } })
}

// Allocate counters only after authentication. Firestore still enforces quotas
// across replicas.
function roomLimits() {
  const limits = deadlines(4096)
  return (key: string, allowance: Allowance) => {
    const now = Date.now()
    const paid = limits.next(key, now)
    const wait = waitFor(now, paid, allowance)
    if (wait > 0) slowDown(wait)
    limits.set(key, payOff(now, paid, allowance))
  }
}

export function signedRooms(rooms: Store, signingKey: string) {
  if (!token(signingKey)) throw Error('Missing or invalid room configuration.')
  const key = createSecretKey(Buffer.from(signingKey, 'base64url'))
  const sign = (message: string) => createHmac('sha256', key).update(message).digest('base64url')
  const matches = (given: unknown, expected: string) =>
    token(given) && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  const take = roomLimits()

  return async (body: Input, network = '') => {
    const { seatToken, room, ...data } = body
    const { op, secret } = data
    if (!isUuid(secret) || typeof op !== 'string') deny()
    if (op === 'create') {
      if (room !== undefined || seatToken !== undefined) deny()
      // Anyone can start a room, so never open one without knowing whose allowance it takes.
      if (!network) deny(notOpen)
      const expires = Date.now() + roomTime.hours * 3_600_000
      take('create:' + network, roomRates.create)
      const result = (await rooms(data, network)) as Input
      if (!isUuid(result.room)) throw Error('Invalid room response.')
      const payload = result.room + '.' + expires
      const invite = payload + '.' + sign('invite:' + payload)
      return { ...result, room: invite, seatToken: sign('seat:' + invite + ':' + secret) }
    }
    if (typeof room !== 'string' || room.length !== 94) deny()
    const [id, expires, signature] = room.split('.')
    if (
      !isUuid(id) ||
      !/^\d{13}$/.test(expires) ||
      !matches(signature, sign('invite:' + id + '.' + expires))
    )
      deny()
    if (Number(expires) <= Date.now()) deny(expired, 410)

    // A room link may request a new seat. Subsequent operations also require
    // proof of admission for this exact secret. Firestore checks current rights.
    const proof = sign('seat:' + room + ':' + secret)
    if (op === 'join') {
      if (seatToken !== undefined) deny()
      // One network with the link cannot use up everyone else's way in.
      take('join:' + id + network, roomRates.join)
    } else {
      if (!matches(seatToken, proof)) deny()
      if (!hasKey(kinds, op)) deny()
      // A denied request must not spend another member's room capacity.
      const kind = kinds[op]
      take(kind + ':' + sha256(proof).toString('hex'), roomRates[kind])
    }
    take(id, roomRates.all)
    const result = await rooms({ ...data, room: id }, network)
    return op === 'join' ? { ...(result as Input), seatToken: proof } : result
  }
}

// Validate the key before listening, but share a single connection attempt only
// after authentication and admission. A failed open may retry on a new request.
export function paperRooms(
  signingKey: string,
  open: () => Promise<{ store: Store; close(): Promise<void> }>,
) {
  let pending: ReturnType<typeof open> | undefined
  let stopped = false
  const rooms = signedRooms(async (body, network) => {
    if (stopped) throw Error()
    pending ??= open().catch((error) => {
      pending = undefined
      throw error
    })
    const db = await pending
    if (stopped) throw Error()
    return db.store(body, network)
  }, signingKey)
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
