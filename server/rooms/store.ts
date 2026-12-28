import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type {
  DocumentSnapshot,
  Firestore,
  Timestamp,
  Transaction,
  WriteBatch,
} from '@google-cloud/firestore'
import { isTicker } from '../../src/market/assets.ts'
import { roomRates, roomSize, roomTime, type Allowance } from '../../src/shared/limits.ts'
import {
  type Board,
  type Cursor,
  type Update,
  isViewport,
  point,
  shape,
} from '../../src/rooms/protocol.ts'
import {
  chartChanged,
  check,
  checkSpace,
  checkTradeVersions,
  closed,
  denied,
  displayName,
  expired,
  firstLines,
  full,
  hostOnly,
  message,
  outsider,
  relayedOnly,
  removed,
  slowDown,
  stroke,
  text,
  tradeMarkers,
  validId,
  view,
  type Input,
} from './rules.ts'
import { atomic, isConflict } from '../storage/atomic.ts'
import { deadlines, payOff, waitFor } from '../shared/allowances.ts'
import { roomBudget } from './spending.ts'
import { sha256 } from '../shared/hash.ts'

const roomChanged = 'Room changed. Try again.'

type Delta = NonNullable<Update['delta']>
type Appends = Delta['op'][]
interface Room {
  host: string
  revision: number
  // Ordered, bounded list. All seat changes serialize on this document.
  members: string[]
  expiresAt: Timestamp
  joinAt?: number
  // Once closed, only people who already have a seat can come back.
  locked?: boolean
  // Set once the host turns someone's drawing off, so coming back as someone new doesn't undo it.
  viewOnly?: boolean
  // Seats the host took away. They cannot be claimed again.
  removed?: string[]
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

interface SyncBatch {
  callers: { id: string; revision: unknown }[]
  snapshot: Promise<{
    state: Room
    seats: Map<string, Seat>
    versionOf: (id: string) => Timestamp | undefined
    latest?: { board: Board; appends: Appends }
  }>
}

const hostOps = new Set<unknown>(['end', 'access', 'lock', 'remove', 'answer', 'view', 'clear'])
function targetId(peer: unknown, caller: string) {
  check(typeof peer === 'string' && /^[a-f0-9]{32}$/.test(peer) && peer !== caller)
  return peer
}
function consume(now: number, paid: number = 0, allowance: Allowance) {
  if (waitFor(now, paid, allowance) > 0) slowDown(allowance.everyMs)
  return payOff(now, paid, allowance)
}
const isRemoved = (state: Room, id: string) => !!state.removed?.includes(id)
function seat(name: string, expiresAt: Timestamp | Date, seen: number, draw = 1, old?: Seat): Seat {
  return {
    chatAt: old?.chatAt ?? 0,
    editAt: old?.editAt ?? 0,
    controlAt: old?.controlAt ?? 0,
    name,
    draw: old?.draw ?? draw,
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
    .filter(([, p]) => p.seen > now - roomTime.awayMs)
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

function presence(body: Input, self: Seat, now: number, owner: boolean) {
  const patch: Partial<Seat> = {}
  const linked = body.linked ? 1 : 0
  const heartbeat = self.seen < now - 6000 || self.linked !== linked
  if (heartbeat || body.cursor !== undefined) {
    const cursor = body.cursor as Partial<Cursor> | undefined
    const pos =
      point(cursor?.p) && isTicker(cursor.symbol) ? { p: cursor.p, symbol: cursor.symbol } : null
    const line = pos && self.draw && shape(cursor?.line, true)
    const viewport = owner && isViewport(body.viewport) ? body.viewport : undefined
    const sample = pos || viewport ? JSON.stringify({ ...pos, line: line || undefined, viewport }) : null
    // Refresh a held cursor well before its 3.2s visual expiry. Distinguish
    // two different positions even when the server clock hasn't advanced.
    if (heartbeat || sample !== self.cursor || (pos && now - self.seen >= 1000)) {
      patch.seen = Math.max(now, self.seen + 1)
      patch.linked = linked
      patch.cursor = sample
    }
  }
  if (body.trades !== undefined) {
    const shared = tradeMarkers(body, now)
    if (shared.tradeRev > self.tradeRev) Object.assign(patch, shared)
  }
  return patch
}

// The last 16 appends are still in the board, including after the message
// window rolls. Store just their order. Any non-append edit resets this suffix.
function changes(body: Input, revision: number, board: Board, appends: Appends) {
  if ((body.op === 'sync' || body.delta) && body.revision === revision) return { revision, board: null }
  if (!body.delta || typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision))
    return { revision, board }
  const gap = revision - body.revision
  if (gap < 1 || gap > appends.length || (gap > 1 && body.replay !== true)) return { revision, board }

  let chat = board.messages.length
  let line = board.lines.length
  const deltas: Delta[] = []
  for (let i = appends.length - 1; i >= appends.length - gap; i--)
    deltas.push(
      appends[i] === 'chat'
        ? { op: 'chat', item: board.messages[--chat] }
        : { op: 'add', item: board.lines[--line] },
    )
  return gap === 1 ? { revision, delta: deltas[0] } : { revision, deltas: deltas.reverse() }
}

// The board as saved at a new revision. Without appends, everyone reads it again in full.
function boardChange(board: Board, revision: number, ops: Appends = [], latest?: Delta) {
  const data = JSON.stringify(board)
  check(data.length < roomSize.boardBytes, full, 409)
  return { board: data, delta: latest ? JSON.stringify(latest) : null, replay: { revision, ops } }
}

// Mutate a private copy of the transaction's board. False means a duplicate receipt.
// A stale correction must neither overwrite a newer stroke nor undo another author's work.
function edit(
  board: Board,
  body: Input,
  id: string,
  actor: Seat,
  host: string,
  revision: number,
  now: number,
): Delta | false | undefined {
  const { op, uid, symbol } = body
  if (op === 'view') {
    Object.assign(board, view(body))
    return
  }
  if (op === 'chat') {
    const said = message(body.text)
    const from = body.retryFrom
    if (from !== undefined)
      check(typeof from === 'number' && Number.isSafeInteger(from) && from > 0 && validId(uid))
    const prior = board.messages.find((m) => m.id === id && m.uid === uid)
    if (prior) {
      check(prior.text === said, 'Message ID already used.', 409)
      return false
    }
    if (typeof from === 'number')
      check(
        revision <= from + roomSize.messages || board.messages.length < roomSize.messages,
        'Message too old to verify delivery.',
        412,
      )
    const item = { id, name: actor.name, text: said, at: now, uid: validId(uid) ? uid : randomUUID() }
    if (board.messages.length >= roomSize.messages) board.messages.shift()
    board.messages.push(item)
    return { op, item }
  }
  if (op === 'add') {
    const line = stroke(body.line)
    check(validId(uid) && isTicker(symbol))
    check(board.symbol === symbol, chartChanged, 409)
    if (board.lines.some((l) => l.uid === uid)) return false
    const item = { ...line, id, uid, symbol }
    board.lines.push(item)
    checkSpace(board.lines, id, host)
    return { op, item }
  }
  check(op === 'clear' || op === 'undo' || op === 'replace')
  check(board.symbol === symbol, chartChanged, 409)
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
  const change = <T>(prepare: (tx: Transaction, writes: () => WriteBatch) => Promise<T>) =>
    atomic(db, prepare).catch((error) => {
      check(!isConflict(error), roomChanged, 409)
      throw error
    })
  const polls = new Map<string, SyncBatch>()
  const pace = deadlines(4096)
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
  const budget = roomBudget()
  return async (body: Input, network: string) => {
    const { op, secret, room } = body
    check(validId(secret))
    budget.check(network, op === 'create' || op === 'join')
    // Allow for the most any one change can read and write. Polls are counted exactly.
    if (op !== 'sync') budget.charge(network, roomSize.people + 2, 3)
    const id = sha256(secret).toString('hex').slice(0, 32)
    if (op === 'create') {
      const ref = db.collection('rooms').doc(randomUUID())
      const market = view(body)
      const board = { ...market, lines: firstLines(body.lines, id, market.symbol), messages: [] }
      const name = displayName(body.name, [], true)
      const now = Date.now()
      // The SDK serializes Date to a Timestamp, also used for TTL on every child.
      const expiresAt = new Date(now + roomTime.hours * 3_600_000)
      const batch = db.batch()
      batch.create(ref, { host: id, revision: 1, members: [id], expiresAt })
      batch.create(ref.collection('roomBoards').doc('current'), {
        board: JSON.stringify(board),
        expiresAt,
      })
      batch.create(ref.collection('roomPeers').doc(id), seat(name, expiresAt, now))
      await batch.commit()
      return { room: ref.id, id, host: id, board, revision: 1 }
    }
    check(validId(room))
    checkTradeVersions(body.tradeVersions)
    const ref = db.collection('rooms').doc(room)
    const peers = ref.collection('roomPeers')
    const me = peers.doc(id)
    const current = ref.collection('roomBoards').doc('current')
    async function header(tx: Transaction) {
      const doc = await tx.get(ref)
      const state = doc.data() as Room | undefined
      check(state && state.expiresAt.toMillis() > Date.now(), expired, 410)
      if (op !== 'sync') check(!isRemoved(state, id), removed, 410)
      if (op !== 'join' && op !== 'sync') check(state.members.includes(id), outsider, 403)
      return { ...state, version: { lastUpdateTime: doc.updateTime } }
    }
    async function seatsFor(tx: Transaction, state: Room, includeBoard = false) {
      const refs = state.members.map((peer) => peers.doc(peer))
      if (includeBoard) refs.push(current)
      const docs = await tx.getAll(...refs)
      const latest = includeBoard ? contents(docs.pop()!, state.revision) : undefined
      const seats = new Map<string, Seat>()
      for (const doc of docs) {
        check(doc.exists, expired, 410)
        seats.set(doc.id, doc.data() as Seat)
      }
      return {
        latest,
        seats,
        versionOf: (peer: string) => docs.find((doc) => doc.id === peer)?.updateTime,
      }
    }
    function contents(doc: DocumentSnapshot, revision: number) {
      const data = doc.data()
      check(data, expired, 410)
      // A previous release may have written the board without advancing the
      // replay window. Its last delta alone is still safe to serve.
      const appends: Appends =
        data.replay?.revision === revision
          ? data.replay.ops
          : data.delta
            ? [JSON.parse(data.delta).op]
            : []
      return {
        board: JSON.parse(data.board) as Board,
        version: { lastUpdateTime: doc.updateTime },
        appends,
      }
    }

    if (op === 'sync') {
      const readSync = (callers: SyncBatch['callers']) =>
        db.runTransaction(
          async (tx) => {
            const state = await header(tx)
            const admitted = callers.filter((c) => state.members.includes(c.id))
            if (!admitted.length)
              return { state, seats: new Map<string, Seat>(), versionOf: () => undefined }
            // A missed revision needs one extra document, not a second round trip.
            const behind = admitted.some((c) => c.revision !== state.revision)
            return { state, ...(await seatsFor(tx, state, behind)) }
          },
          { readOnly: true },
        )
      // Polls that arrive while a room waits its turn share the next read. A request
      // must never use a snapshot from before it arrived, e.g. after a revocation on
      // another instance. No seat polls faster than its budget, so neither does the room.
      for (let retry = 0; ; retry++) {
        let batch = polls.get(room)
        if (!batch) {
          const callers: SyncBatch['callers'] = []
          const now = performance.now()
          const start = pace.next(room, now + 1)
          pace.set(room, start + roomRates.sync.everyMs)
          const snapshot = wait(start - now).then(() => {
            polls.delete(room)
            return readSync(callers)
          })
          batch = { callers, snapshot }
          polls.set(room, batch)
        }
        batch.callers.push({ id, revision: body.revision })
        const { state, seats, versionOf, latest } = await batch.snapshot.catch((error) => {
          // Each HTTP caller needs its own readable error body.
          throw error instanceof Response ? error.clone() : error
        })
        const version = versionOf(id)
        const self = seats.get(id)
        // People polling together share one read, and its cost.
        const reads = 1 + seats.size + (latest ? 1 : 0)
        budget.charge(network, reads / batch.callers.length, 0)
        check(!isRemoved(state, id), removed, 410)
        check(self && version, outsider, 403)
        const { revision, host } = state
        const now = Date.now()
        check(state.expiresAt.toMillis() > now, expired, 410)
        const patch = presence(body, self, now, host === id)
        const changed = Object.keys(patch).length > 0
        const mine = changed ? new Map(seats).set(id, { ...self, ...patch }) : seats
        const update =
          latest && body.revision !== revision
            ? changes(body, revision, latest.board, latest.appends)
            : { revision, board: null }
        const people = roster(state, mine, id, body, now)
        const response = {
          id,
          host,
          ...update,
          people,
          locked: !!state.locked,
          viewOnly: !!state.viewOnly,
        }
        if (!changed) return response
        budget.charge(network, 0, 1)
        // Presence writes are never shared. A concurrent role or seat change
        // invalidates this version and forces a fresh read.
        try {
          await me.update(patch, { lastUpdateTime: version })
          return response
        } catch (error) {
          if (!isConflict(error)) throw error
          check(retry < 3, roomChanged, 409)
        }
      }
    }

    if (op === 'join') {
      const joined = await sequence(room, () =>
        change(async (tx, writes) => {
          const state = await header(tx)
          const { host, revision, expiresAt, locked = false, viewOnly = false } = state
          check(!locked || state.members.includes(id), closed, 403)
          const now = Date.now()
          const joinAt = consume(now, state.joinAt, roomRates.join)
          const { seats, versionOf } = await seatsFor(tx, state)
          for (const [peer, p] of seats) {
            // Nobody can take a seat in a closed room, so keep it for whoever left.
            if (peer === host || locked || p.seen > now - roomTime.awayMs) continue
            seats.delete(peer)
            // A heartbeat between the read and commit must keep the seat alive.
            if (peer !== id) writes().delete(peers.doc(peer), { lastUpdateTime: versionOf(peer) })
          }
          if (!seats.has(id) && seats.size >= roomSize.people) {
            writes().update(ref, { joinAt }, state.version)
            return null
          }
          const { board } = contents(await tx.get(current), revision)
          const old = seats.get(id)
          const others = [...seats.values()].map((p) => p.name)
          const name = old?.name ?? displayName(body.name, others)
          const member = seat(name, expiresAt, now, viewOnly ? 0 : 1, old)
          seats.set(id, member)
          const version = versionOf(id)
          if (version) writes().update(me, { ...member }, { lastUpdateTime: version })
          else writes().create(me, { ...member })
          writes().update(ref, { members: [...seats.keys()], joinAt }, state.version)
          return {
            id,
            host,
            revision,
            board,
            people: roster(state, seats, id, body, now),
            locked,
            viewOnly,
          }
        }),
      )
      check(joined, 'This room is full.', 403)
      return joined
    }

    return sequence(room, () =>
      change(async (tx, writes) => {
        const state = await header(tx)
        const { host, revision, members } = state
        const owner = host === id
        if (hostOps.has(op)) check(owner, hostOnly, 403)
        if (op === 'end') {
          // Parent deletion does not cascade. Its version guards the complete
          // membership list so concurrent joins cannot leave an orphan behind.
          for (const peer of members) writes().delete(peers.doc(peer))
          writes().delete(current)
          writes().delete(ref, state.version)
          return { ended: true }
        }
        if (op === 'leave') {
          check(!owner)
          writes().delete(me)
          writes().update(ref, { members: members.filter((peer) => peer !== id) }, state.version)
          return { left: true }
        }
        if (op === 'access' || op === 'lock' || op === 'remove') {
          const { seats, versionOf } = await seatsFor(tx, state)
          const now = Date.now()
          const controlAt = consume(now, seats.get(id)!.controlAt, roomRates.control)
          const { board, version } = contents(await tx.get(current), revision)
          writes().update(me, { controlAt }, { lastUpdateTime: versionOf(id) })
          const reply = (at: number, rules: Pick<Room, 'locked' | 'viewOnly'> = {}) => {
            const { locked = false, viewOnly = false } = { ...state, ...rules }
            const people = roster(state, seats, id, body, now)
            return { id, host, revision: at, board, people, locked, viewOnly }
          }
          if (op === 'lock') {
            const { locked } = body
            check(typeof locked === 'boolean')
            writes().update(ref, { locked }, state.version)
            return reply(revision, { locked })
          }
          // Without a person, access is for whoever joins next.
          if (op === 'access' && body.peer === undefined) {
            check(typeof body.allow === 'boolean')
            const viewOnly = !body.allow
            writes().update(ref, { viewOnly }, state.version)
            return reply(revision, { viewOnly })
          }
          const peer = targetId(body.peer, id)
          if (op === 'access') {
            check(typeof body.allow === 'boolean')
            const viewOnly = state.viewOnly || !body.allow
            const target = seats.get(peer)
            if (target) {
              const patch = { draw: Number(body.allow), cursor: null }
              Object.assign(target, patch)
              writes().update(peers.doc(peer), patch, { lastUpdateTime: versionOf(peer) })
            }
            if (viewOnly !== !!state.viewOnly) writes().update(ref, { viewOnly }, state.version)
            return reply(revision, { viewOnly })
          }
          // The link still works for someone who was removed, so close the room behind them.
          // Take what they posted too, since abuse is the usual reason.
          board.messages = board.messages.filter((m) => m.id !== peer)
          board.lines = board.lines.filter((l) => l.id !== peer)
          seats.delete(peer)
          writes().delete(peers.doc(peer))
          writes().update(current, boardChange(board, revision + 1), version)
          writes().update(
            ref,
            {
              members: [...seats.keys()],
              removed: [...(state.removed ?? []), peer].slice(-64),
              locked: true,
              revision: revision + 1,
            },
            state.version,
          )
          return reply(revision + 1, { locked: true })
        }
        // Header membership is sufficient for chat. For drawings, check the
        // current seat's permission before requesting a potentially large board.
        const [member, snapshot] = op === 'chat' ? await tx.getAll(me, current) : [await tx.get(me)]
        const actor = member.data() as Seat | undefined
        check(actor, outsider, 403)
        const now = Date.now()
        const version = { lastUpdateTime: member.updateTime }
        if (op === 'offer' || op === 'answer') {
          const controlAt = consume(now, actor.controlAt, roomRates.control)
          const sdp = relayedOnly(text(body.sdp, 12000))
          if (op === 'offer') {
            check(!owner)
            writes().update(me, { controlAt, offer: sdp, answer: null }, version)
          } else {
            const offer = text(body.offer, 12000)
            const target = await tx.get(peers.doc(targetId(body.peer, id)))
            if (target.get('offer') === offer)
              writes().update(target.ref, { answer: sdp }, { lastUpdateTime: target.updateTime })
            writes().update(me, { controlAt }, version)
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
            ? { chatAt: consume(now, actor.chatAt, roomRates.chat) }
            : op === 'view'
              ? { controlAt: consume(now, actor.controlAt, roomRates.control) }
              : { editAt: consume(now, actor.editAt, roomRates.edit) }
        const {
          board,
          appends,
          version: boardVersion,
        } = contents(snapshot ?? (await tx.get(current)), revision)
        const next = edit(board, body, id, actor, host, revision, now)
        writes().update(me, quota, version)
        const append = op === 'add' || op === 'chat'
        if (next === false) return append ? changes(body, revision, board, appends) : { revision, board }
        const ops = next ? appends.concat(next.op).slice(-16) : []
        writes().update(current, boardChange(board, revision + 1, ops, next), boardVersion)
        writes().update(ref, { revision: revision + 1 }, state.version)
        return append ? changes(body, revision + 1, board, ops) : { revision: revision + 1, board }
      }),
    )
  }
}
