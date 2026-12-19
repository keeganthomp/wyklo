import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { Firestore, Timestamp, Transaction, WriteBatch } from '@google-cloud/firestore'
import { isTicker } from '../src/market/assets.ts'
import { isFrame } from '../src/market/timeline.ts'
import {
  type Board,
  type Cursor,
  type Update,
  point,
  shape,
  sharedTradeLimit,
} from '../src/rooms/protocol.ts'

type Input = Record<string, unknown>
type Delta = Update['delta']
interface Room {
  host: string
  revision: number
  // Ordered, bounded list. All seat changes serialize on this document.
  members: string[]
  expiresAt: Timestamp
  joinAt?: number
}
interface Seat {
  name: string
  seen: number
  draw: number
  linked: number
  cursor: string | null
  offer: string | null
  answer: string | null
  trades: string | null
  tradeRev: number
  expiresAt: Timestamp | Date
  chatAt?: number
  editAt?: number
  controlAt?: number
}

// Locking readers that all try to upgrade to writers can stall an entire room
// until an SDK retry. Read a consistent snapshot, then verify the exact document
// versions in one atomic write. Never retry an ambiguous network failure.
async function atomic<T>(db: Firestore, prepare: (tx: Transaction, batch: WriteBatch) => Promise<T>) {
  for (let retry = 0; ; retry++) {
    const batch = db.batch()
    const response = await db.runTransaction((tx) => prepare(tx, batch), { readOnly: true })
    try {
      await batch.commit()
      return response
    } catch (error) {
      const code = (error as { code?: number }).code
      if (code !== 9 && code !== 5 && code !== 6 && code !== 10) throw error
      check(retry < 6, 'Room changed. Try again.', 409)
      await wait(Math.random() * (8 << retry))
    }
  }
}

const day = 86400000
const expired = 'This room has ended or the link has expired.'
const denied = 'The host controls drawing access.'
const full = 'Room full. Clear a few drawings first.'
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
function check(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new Response(message, { status })
}
function text(value: unknown, max: number) {
  check(typeof value === 'string' && value.trim() && value.length <= max)
  return value.trim()
}
function targetId(peer: unknown, caller: string) {
  check(typeof peer === 'string' && /^[a-f0-9]{32}$/.test(peer) && peer !== caller)
  return peer
}
function view({ symbol, frame }: Input) {
  check(isTicker(symbol) && isFrame(frame))
  return { symbol, frame }
}
function consume(now: number, available: number = 0, burst: number, spacing: number) {
  if (available > now + (burst - 1) * spacing)
    throw new Response('Slow down and try again shortly.', {
      status: 429,
      headers: { 'Retry-After': String(Math.ceil(spacing / 1000)), 'Cache-Control': 'no-store' },
    })
  return Math.max(available, now) + spacing
}
function seat(name: string, expiresAt: Timestamp | Date, seen: number, old?: Seat): Seat {
  return {
    chatAt: old?.chatAt ?? 0,
    editAt: old?.editAt ?? 0,
    controlAt: old?.controlAt ?? 0,
    name: old?.name ?? name,
    draw: old?.draw ?? 0,
    expiresAt,
    seen,
    linked: 0,
    offer: null,
    answer: null,
    cursor: null,
    trades: null,
    tradeRev: old ? Math.max(old.tradeRev, seen) : 0,
  }
}

// Project only the caller's permitted signaling fields. Internal quota timestamps,
// expiration and hidden marker versions must never cross the wire.
function roster(state: Room, seats: Map<string, Seat>, id: string, body: Input, now: number) {
  const versions = body.tradeVersions as Record<string, number> | undefined
  return [...seats]
    .filter(([, p]) => p.seen > now - 30000)
    .map(([peer, p]) => ({
      id: peer,
      name: p.name,
      draw: p.draw,
      seen: p.seen,
      linked: p.linked,
      cursor: p.cursor,
      tradeRev: p.trades ? p.tradeRev : null,
      trades: versions?.[peer] === p.tradeRev ? null : p.trades,
      offer: id === state.host && !p.linked && !p.answer ? p.offer : null,
      answer: peer === id && !p.linked && body.answered !== true ? p.answer : null,
    }))
}

function presence(body: Input, self: Seat, now: number) {
  const patch: Partial<Seat> = {}
  const linked = body.linked ? 1 : 0
  if (self.seen < now - 6000 || self.linked !== linked || body.cursor !== undefined) {
    const cursor = body.cursor as Partial<Cursor> | undefined
    const pos =
      point(cursor?.p) && isTicker(cursor.symbol) ? { p: cursor.p, symbol: cursor.symbol } : null
    const line = pos && self.draw && shape(cursor?.line, true)
    patch.seen = now
    patch.linked = linked
    patch.cursor = pos && JSON.stringify(line ? { ...pos, line } : pos)
  }
  const { trades, tradeRev } = body
  if (trades !== undefined) {
    check(
      typeof tradeRev === 'number' &&
        Number.isSafeInteger(tradeRev) &&
        tradeRev > 0 &&
        Array.isArray(trades) &&
        trades.length <= sharedTradeLimit,
    )
    for (const marker of trades) {
      check(Array.isArray(marker) && marker.length === 4)
      const [minute, symbol, buy, paper] = marker
      check(
        Number.isSafeInteger(minute) &&
          Math.abs(minute * 60000 - now) < day + 60000 &&
          isTicker(symbol) &&
          typeof buy === 'boolean' &&
          typeof paper === 'boolean',
      )
    }
    if (tradeRev > self.tradeRev) {
      patch.tradeRev = tradeRev
      patch.trades = trades.length ? JSON.stringify(trades) : null
    }
  }
  return patch
}

function changes(body: Input, revision: number, board: Board, delta: Delta) {
  if (delta && body.delta && typeof body.revision === 'number' && body.revision === revision - 1)
    return { revision, delta }
  if ((body.op === 'sync' || body.delta) && body.revision === revision) return { revision, board: null }
  return { revision, board }
}

// Mutate a private copy of the transaction's board. False means a duplicate receipt.
// A stale correction must neither overwrite a newer stroke nor undo another author's work.
function edit(
  board: Board,
  body: Input,
  id: string,
  actor: Seat,
  revision: number,
  now: number,
): Delta | false {
  const { op, uid, symbol } = body
  if (op === 'view') {
    Object.assign(board, view(body))
    return
  }
  if (op === 'chat') {
    const message = text(body.text, 500)
    const from = body.retryFrom
    if (from !== undefined)
      check(typeof from === 'number' && Number.isSafeInteger(from) && from > 0 && validId(uid))
    const prior = board.messages.find((m) => m.id === id && m.uid === uid)
    if (prior) {
      check(prior.text === message, 'Message ID already used.', 409)
      return false
    }
    if (typeof from === 'number')
      check(
        revision <= from + 80 || board.messages.length < 80,
        'Message too old to verify delivery.',
        412,
      )
    const item = { id, name: actor.name, text: message, at: now, uid: validId(uid) ? uid : randomUUID() }
    if (board.messages.length >= 80) board.messages.shift()
    board.messages.push(item)
    return { op, item }
  }
  if (op === 'add') {
    const line = shape(body.line)
    check(line && validId(uid) && isTicker(symbol))
    check(board.symbol === symbol, 'The chart changed. Try again.', 409)
    if (board.lines.some((l) => l.uid === uid)) return false
    check(board.lines.length < 250, full, 409)
    const item = { ...line, id, uid, symbol }
    board.lines.push(item)
    return { op, item }
  }
  check(op === 'clear' || op === 'undo' || op === 'replace')
  check(board.symbol === symbol, 'The chart changed. Try again.', 409)
  if (op === 'clear') {
    board.lines = board.lines.filter((l) => l.symbol !== symbol)
    return
  }
  const move = op === 'replace' ? shape(body.line) : undefined
  if (op === 'replace') check(move && move.kind !== 'brush' && validId(uid))
  const rev = op === 'undo' && body.rev === undefined ? 0 : body.rev
  check(typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0)
  const i = board.lines.findLastIndex(
    (l) => l.symbol === symbol && l.id === id && (uid === undefined || l.uid === uid),
  )
  if (i === -1 && !move) return false
  const current = board.lines[i]
  check(current, 'This drawing is no longer editable.', 409)
  if (move) {
    check(current.kind === move.kind && current.text === move.text)
    if (current.rev === rev + 1 && JSON.stringify(current.points) === JSON.stringify(move.points))
      return false
  }
  check((current.rev ?? 0) === rev, 'This drawing changed. Try again.', 409)
  if (move) board.lines[i] = { ...current, points: move.points, rev: rev + 1 }
  else board.lines.splice(i, 1)
  return undefined
}

// Keep board JSON out of the frequent presence reads. The serialized form also
// preserves coordinate tuples, which Firestore cannot store as nested arrays.
// Every document carries its own TTL. Expiry is enforced at read time too.
export function firestoreRooms(db: Firestore) {
  // Coalesce local contention without relying on instance affinity. Every
  // cross-instance race is still guarded by Firestore at commit.
  const queued = new Map<string, Promise<unknown>>()
  async function sequence<T>(key: string, run: () => Promise<T>) {
    const previous = queued.get(key)
    const next = previous ? previous.then(run, run) : run()
    queued.set(key, next)
    try {
      return await next
    } finally {
      if (queued.get(key) === next) queued.delete(key)
    }
  }
  return async (body: Input, client = 'shared') => {
    const { op, secret, room } = body
    check(validId(secret))
    const id = createHash('sha256').update(secret).digest('hex').slice(0, 32)
    const shared = client === 'shared'
    async function admit(burst: number, spacing: number) {
      const bucket = db.collection('roomLimits').doc(op + ':' + encodeURIComponent(client))
      await sequence(bucket.path, () =>
        atomic(db, async (tx, batch) => {
          const prior = await tx.get(bucket)
          const next = consume(Date.now(), prior.get('available'), burst, spacing)
          const value = { available: next, expiresAt: new Date(next + 60000) }
          if (prior.exists) batch.update(bucket, value, { lastUpdateTime: prior.updateTime })
          else batch.create(bucket, value)
        }),
      )
    }
    if (op === 'create') {
      const ref = db.collection('rooms').doc(randomUUID())
      const board = { ...view(body), lines: [], messages: [] }
      const name = text(body.name, 24)
      await admit(shared ? 24 : 4, shared ? 1000 : 30000)
      const now = Date.now()
      // The SDK serializes Date to a Timestamp, also used for TTL on every child.
      const expiresAt = new Date(now + day)
      const batch = db.batch()
      batch.create(ref, { host: id, revision: 1, members: [id], expiresAt })
      batch.create(ref.collection('roomBoards').doc('current'), {
        board: JSON.stringify(board),
        expiresAt,
      })
      batch.create(ref.collection('roomPeers').doc(id), { ...seat(name, expiresAt, now), draw: 1 })
      await batch.commit()
      return { room: ref.id, id, host: id, board, revision: 1 }
    }
    check(validId(room))
    const versions = body.tradeVersions
    if (versions !== undefined)
      check(
        versions &&
          typeof versions === 'object' &&
          !Array.isArray(versions) &&
          Object.keys(versions).length <= 12 &&
          Object.entries(versions).every(
            ([key, rev]) => /^[a-f0-9]{32}$/.test(key) && Number.isSafeInteger(rev),
          ),
      )
    const ref = db.collection('rooms').doc(room)
    const peers = ref.collection('roomPeers')
    const me = peers.doc(id)
    const current = ref.collection('roomBoards').doc('current')
    async function header(tx: Transaction) {
      const doc = await tx.get(ref)
      const state = doc.data() as Room | undefined
      check(state && state.expiresAt.toMillis() > Date.now(), expired, 410)
      if (op !== 'join') check(state.members.includes(id), 'Join the room first.', 403)
      return { ...state, version: { lastUpdateTime: doc.updateTime } }
    }
    async function seatsFor(tx: Transaction, state: Room) {
      const docs = await tx.getAll(...state.members.map((peer) => peers.doc(peer)))
      const seats = new Map<string, Seat>()
      for (const doc of docs) {
        check(doc.exists, expired, 410)
        seats.set(doc.id, doc.data() as Seat)
      }
      return { seats, versionOf: (peer: string) => docs.find((doc) => doc.id === peer)?.updateTime }
    }
    async function contents(tx: Transaction) {
      const doc = await tx.get(current)
      const data = doc.data()
      check(data, expired, 410)
      return {
        board: JSON.parse(data.board) as Board,
        version: { lastUpdateTime: doc.updateTime },
        delta: data.delta ? (JSON.parse(data.delta) as Delta) : undefined,
      }
    }

    if (op === 'sync') {
      // A read-only snapshot avoids locking every participant for every mouse
      // move. Condition a necessary presence write on the seat's exact version.
      // A concurrent revoke, leave, newer marker or room end forces revalidation.
      for (let retry = 0; ; retry++) {
        const result = await db.runTransaction(
          async (tx) => {
            const state = await header(tx)
            const { seats, versionOf } = await seatsFor(tx, state)
            const version = versionOf(id)
            const self = seats.get(id)
            check(self && version, 'Join the room first.', 403)
            const now = Date.now()
            const patch = presence(body, self, now)
            Object.assign(self, patch)
            const { revision, host } = state
            const latest = body.revision === revision ? undefined : await contents(tx)
            const update = latest
              ? changes(body, revision, latest.board, latest.delta)
              : { revision, board: null }
            const snapshot = { id, host, ...update, people: roster(state, seats, id, body, now) }
            return { patch, version, snapshot }
          },
          { readOnly: true },
        )
        const { patch, version, snapshot } = result
        if (!Object.keys(patch).length) return snapshot
        try {
          await me.update(patch, { lastUpdateTime: version })
          return snapshot
        } catch (error) {
          const code = (error as { code?: number }).code
          if (code !== 9 && code !== 5) throw error
          check(retry < 3, 'Room changed. Try again.', 409)
        }
      }
    }

    if (op === 'join') {
      const name = text(body.name, 24)
      // Invalid invites still debit the caller, without allocating a room bucket.
      await admit(shared ? 60 : 16, shared ? 100 : 3000)
      const joined = await sequence(room, () =>
        atomic(db, async (tx, batch) => {
          const state = await header(tx)
          const { host, revision, expiresAt } = state
          const now = Date.now()
          const joinAt = consume(now, state.joinAt, 20, 1000)
          const { seats, versionOf } = await seatsFor(tx, state)
          for (const [peer, p] of seats) {
            if (peer === host || p.seen > now - 30000) continue
            seats.delete(peer)
            // A heartbeat between the read and commit must keep the seat alive.
            if (peer !== id) batch.delete(peers.doc(peer), { lastUpdateTime: versionOf(peer) })
          }
          if (!seats.has(id) && seats.size >= 12) {
            batch.update(ref, { joinAt }, state.version)
            return null
          }
          const { board } = await contents(tx)
          const member = seat(name, expiresAt, now, seats.get(id))
          seats.set(id, member)
          const version = versionOf(id)
          if (version) batch.update(me, { ...member }, { lastUpdateTime: version })
          else batch.create(me, { ...member })
          batch.update(ref, { members: [...seats.keys()], joinAt }, state.version)
          return { id, host, revision, board, people: roster(state, seats, id, body, now) }
        }),
      )
      check(joined, 'This room is full.', 403)
      return joined
    }

    return sequence(room, () =>
      atomic(db, async (tx, batch) => {
        const state = await header(tx)
        const { host, revision, members } = state
        const owner = host === id
        if (op === 'end' || op === 'access' || op === 'answer' || op === 'view' || op === 'clear')
          check(owner, 'Only the host can do that.', 403)
        if (op === 'end') {
          // Parent deletion does not cascade. Its version guards the complete
          // membership list so concurrent joins cannot leave an orphan behind.
          for (const peer of members) batch.delete(peers.doc(peer))
          batch.delete(current)
          batch.delete(ref, state.version)
          return { ended: true }
        }
        if (op === 'leave') {
          check(!owner)
          batch.delete(me)
          batch.update(ref, { members: members.filter((peer) => peer !== id) }, state.version)
          return { left: true }
        }
        if (op === 'access') {
          const peer = targetId(body.peer, id)
          check(typeof body.allow === 'boolean')
          const { seats, versionOf } = await seatsFor(tx, state)
          const now = Date.now()
          const controlAt = consume(now, seats.get(id)!.controlAt, 24, 250)
          const { board } = await contents(tx)
          batch.update(me, { controlAt }, { lastUpdateTime: versionOf(id) })
          const target = seats.get(peer)
          if (target) {
            const patch = { draw: Number(body.allow), cursor: null }
            Object.assign(target, patch)
            batch.update(peers.doc(peer), patch, { lastUpdateTime: versionOf(peer) })
          }
          return { id, host, revision, board, people: roster(state, seats, id, body, now) }
        }
        const member = await tx.get(me)
        const actor = member.data() as Seat | undefined
        check(actor, 'Join the room first.', 403)
        const now = Date.now()
        const version = { lastUpdateTime: member.updateTime }
        if (op === 'offer' || op === 'answer') {
          const controlAt = consume(now, actor.controlAt, 24, 250)
          const sdp = text(body.sdp, 12000)
          if (op === 'offer') {
            check(!owner)
            batch.update(me, { controlAt, offer: sdp, answer: null }, version)
          } else {
            const offer = text(body.offer, 12000)
            const target = await tx.get(peers.doc(targetId(body.peer, id)))
            if (target.get('offer') === offer)
              batch.update(target.ref, { answer: sdp }, { lastUpdateTime: target.updateTime })
            batch.update(me, { controlAt }, version)
          }
          return {}
        }
        check(
          op === 'chat' ||
            op === 'add' ||
            op === 'undo' ||
            op === 'replace' ||
            op === 'clear' ||
            op === 'view',
        )
        if (op !== 'view' && op !== 'chat') check(actor.draw, denied, 403)
        const quota =
          op === 'chat'
            ? { chatAt: consume(now, actor.chatAt, 4, 1000) }
            : op === 'view'
              ? { controlAt: consume(now, actor.controlAt, 24, 250) }
              : { editAt: consume(now, actor.editAt, 18, 167) }
        const { board, delta, version: boardVersion } = await contents(tx)
        const next = edit(board, body, id, actor, revision, now)
        batch.update(me, quota, version)
        const append = op === 'add' || op === 'chat'
        if (next === false) return append ? changes(body, revision, board, delta) : { revision, board }
        const data = JSON.stringify(board)
        check(data.length < 240000, full, 409)
        batch.update(current, { board: data, delta: next ? JSON.stringify(next) : null }, boardVersion)
        batch.update(ref, { revision: revision + 1 }, state.version)
        return append ? changes(body, revision + 1, board, next) : { revision: revision + 1, board }
      }),
    )
  }
}
