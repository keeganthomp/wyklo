import { type Database, guardedWrite } from './database.ts'
import {
  type Board,
  type Peer,
  type Cursor,
  isViewport,
  point,
  shape,
  sharedTradeLimit,
} from '../src/rooms/protocol.ts'
import { isTicker } from '../src/market/assets.ts'
import { isFrame } from '../src/market/timeline.ts'

type Input = Record<string, unknown>
interface State {
  host: string
  revision: number
  payload?: string | null
}
type Member = Pick<Peer, 'name' | 'draw'>
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
const day = 86400000
function requireValue(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new Response(message, { status })
}
function text(value: unknown, max: number) {
  requireValue(typeof value === 'string' && value.trim() && value.length <= max)
  return value.trim()
}
function view({ symbol, frame }: Input) {
  requireValue(isTicker(symbol) && isFrame(frame))
  return { symbol, frame }
}
async function identity(secret: unknown) {
  requireValue(validId(secret))
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  return Array.from(new Uint8Array(hash).slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')
}

// Append on the database's current revision, even for concurrent senders.
// Both engines take the item as a bound JSON string.
function appendItem(db: Database, draw: boolean) {
  if (db.postgres) {
    const list = draw ? 'lines' : 'messages'
    const source = draw
      ? 'board'
      : `CASE WHEN jsonb_array_length(board->'messages')>=80
      THEN board #- '{messages,0}' ELSE board END`
    return `jsonb_insert(${source}, '{${list},-1}', ?::jsonb, true)`
  }
  const path = draw ? '$.lines[#]' : '$.messages[#]'
  const source = draw
    ? 'board'
    : `CASE WHEN json_array_length(board,'$.messages')>=80 THEN json_remove(board,'$.messages[0]') ELSE board END`
  return `json_insert(${source},'${path}',json(?))`
}

function drawingGuard(db: Database) {
  return db.postgres
    ? `AND board->>'symbol'=? AND jsonb_array_length(board->'lines')<250
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(board->'lines') WHERE value->>'uid'=?)`
    : `AND json_extract(board,'$.symbol')=? AND json_array_length(board,'$.lines')<250
        AND NOT EXISTS(SELECT 1 FROM json_each(board,'$.lines') WHERE json_extract(value,'$.uid')=?)`
}

// A retry must not append the same message twice, even across concurrent requests.
// Only the authenticated author's IDs count. The chat window holds 80 messages.
function chatGuard(db: Database) {
  return db.postgres
    ? `AND (revision<=?::bigint OR jsonb_array_length(board->'messages')<80)
       AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(board->'messages') WHERE value->>'id'=? AND value->>'uid'=?)`
    : `AND (revision<=? OR json_array_length(board,'$.messages')<80)
       AND NOT EXISTS(SELECT 1 FROM json_each(board,'$.messages') WHERE json_extract(value,'$.id')=? AND json_extract(value,'$.uid')=?)`
}

function limited(spacing: number): never {
  throw new Response('Slow down and try again shortly.', {
    status: 429,
    headers: { 'Retry-After': String(Math.ceil(spacing / 1000)), 'Cache-Control': 'no-store' },
  })
}

export async function roomRequest(db: Database, body: Input, client = 'shared') {
  const { op, room, secret } = body
  const id = await identity(secret),
    now = Date.now()
  const sql = (q: string, ...args: unknown[]) => db.prepare(q).bind(...args)
  // One timestamp represents the queue of accepted requests. Spend capacity atomically
  // across replicas, with no fixed-window boundary burst or write on rejection.
  async function admit(bucket: string, burst: number, spacing: number) {
    const result = await sql(
      `INSERT INTO room_limits(bucket,available) VALUES(?,?)
      ON CONFLICT(bucket) DO UPDATE SET available=
        CASE WHEN room_limits.available < ? THEN excluded.available ELSE room_limits.available+? END
      WHERE room_limits.available <= ?`,
      bucket,
      now + spacing,
      now,
      spacing,
      now + (burst - 1) * spacing,
    ).run()
    if (!result.meta.changes) limited(spacing)
  }
  const cleanup = () =>
    sql(
      'DELETE FROM room_limits WHERE available < ? AND bucket IN (SELECT bucket FROM room_limits WHERE available < ? ORDER BY available LIMIT 64)',
      now - 60000,
      now - 60000,
    )
  const shared = client === 'shared'
  if (op === 'create') {
    const key = crypto.randomUUID(),
      board = { ...view(body), lines: [], messages: [] }
    await admit('create:' + client, shared ? 24 : 4, shared ? 1000 : 30000)
    await db.batch([
      cleanup(),
      sql(
        'DELETE FROM rooms WHERE id IN (SELECT id FROM rooms WHERE expires < ? ORDER BY expires LIMIT 16)',
        now,
      ),
      sql(
        'INSERT INTO rooms(id,host,expires,board) VALUES(?,?,?,?)',
        key,
        id,
        now + day,
        JSON.stringify(board),
      ),
      sql(
        'INSERT INTO peers(room,id,name,draw,seen) VALUES(?,?,?,1,?)',
        key,
        id,
        text(body.name, 24),
        now,
      ),
    ])
    return { room: key, id, host: id, board, revision: 1 }
  }
  requireValue(validId(room))
  if (body.tradeVersions !== undefined) {
    const versions = body.tradeVersions
    requireValue(
      versions &&
        typeof versions === 'object' &&
        !Array.isArray(versions) &&
        Object.keys(versions).length <= 12 &&
        Object.entries(versions).every(
          ([key, v]) => /^[a-f0-9]{32}$/.test(key) && Number.isSafeInteger(v),
        ),
    )
  }
  // Clients one revision behind need only the new message or drawing.
  // Older tabs and readers recovering after a gap get a complete board.
  const since =
    body.delta && typeof body.revision === 'number' && Number.isSafeInteger(body.revision)
      ? body.revision
      : -1
  const read = () =>
    sql(
      `SELECT host,revision,
      CAST(CASE WHEN NOT EXISTS(SELECT 1 FROM peers WHERE room=rooms.id AND id=?) THEN NULL
           WHEN revision=? AND delta IS NOT NULL THEN delta
           WHEN revision<>? THEN board END AS text) AS payload
      FROM rooms WHERE id=? AND expires>?`,
      id,
      since + 1,
      op === 'sync' || body.delta ? Number(body.revision) || 0 : 0,
      room,
      now,
    )
  function changes(state: State) {
    requireValue(state, 'This room has ended or the link has expired.', 410)
    const value = state.payload && JSON.parse(state.payload)
    return value?.op
      ? { revision: state.revision, delta: value }
      : { revision: state.revision, board: value }
  }
  const changed = db.postgres
    ? 'tradeRev::text IS DISTINCT FROM (?::jsonb ->> id)'
    : `tradeRev IS NOT json_extract(?, '$."' || id || '"')`
  const roster = () =>
    sql(
      `SELECT id,name,draw,CAST(seen AS double precision) AS seen,linked,cursor,
      CASE WHEN trades IS NOT NULL THEN CAST(tradeRev AS double precision) END AS "tradeRev",
      CASE WHEN trades IS NOT NULL AND ${changed} THEN trades END AS trades,
      CASE WHEN (SELECT host FROM rooms WHERE id=?)=? AND linked=0 AND answer IS NULL THEN offer END AS offer,
      CASE WHEN id=? AND linked=0 AND ?=1 THEN answer END AS answer
    FROM peers WHERE room=? AND seen>? AND EXISTS(SELECT 1 FROM peers AS self WHERE self.room=? AND self.id=?) ORDER BY rowid`,
      JSON.stringify(body.tradeVersions || {}),
      room,
      id,
      id,
      Number(body.answered !== true),
      room,
      now - 30000,
      room,
      id,
    )
  const snapshot = (state: State, people: Peer[]) => {
    requireValue(state, 'This room has ended or the link has expired.', 410)
    requireValue(
      people.some((p) => p.id === id),
      'Join the room first.',
      403,
    )
    return {
      id,
      host: state.host,
      ...changes(state),
      people,
    }
  }
  // Batch presence and reads into one transaction, skipping idle writes.
  if (op === 'sync') {
    const cursor = body.cursor as Partial<Cursor> | null | undefined
    const pos =
      point(cursor?.p) && isTicker(cursor.symbol) ? { p: cursor.p, symbol: cursor.symbol } : null
    const preview = pos && shape(cursor?.line, true)
    const motion = preview ? { ...pos, line: preview } : pos
    const viewport = isViewport(body.viewport) ? body.viewport : undefined
    const linked = body.linked ? 1 : 0
    const updates = []
    if (body.trades !== undefined) {
      const { trades, tradeRev } = body
      requireValue(
        typeof tradeRev === 'number' &&
          Number.isSafeInteger(tradeRev) &&
          tradeRev > 0 &&
          Array.isArray(trades) &&
          trades.length <= sharedTradeLimit,
      )
      for (const marker of trades) {
        requireValue(Array.isArray(marker) && marker.length === 4)
        const [minute, symbol, buy, paper] = marker
        requireValue(
          Number.isSafeInteger(minute) &&
            Math.abs(minute * 60000 - now) < day + 60000 &&
            isTicker(symbol) &&
            typeof buy === 'boolean' &&
            typeof paper === 'boolean',
        )
      }
      // Delayed packets cannot restore markers removed by a newer privacy change.
      updates.push(
        sql(
          'UPDATE peers SET trades=?,tradeRev=? WHERE room=? AND id=? AND tradeRev<?',
          trades.length ? JSON.stringify(trades) : null,
          tradeRev,
          room,
          id,
          tradeRev,
        ),
      )
    }
    const results = await db.batch([
      sql(
        `UPDATE peers SET seen=CASE WHEN seen>=? THEN seen+1 ELSE ? END,linked=?,cursor=CASE
          WHEN id=(SELECT host FROM rooms WHERE id=?) THEN ?
          WHEN draw=1 THEN ? ELSE ? END
        WHERE room=? AND id=? AND (seen<? OR linked<>? OR ?=1)`,
        now,
        now,
        linked,
        room,
        viewport ? JSON.stringify({ ...motion, viewport }) : motion && JSON.stringify(motion),
        motion && JSON.stringify(motion),
        pos && JSON.stringify(pos),
        room,
        id,
        now - 6000,
        linked,
        Number(cursor !== undefined),
      ),
      ...updates,
      read(),
      roster(),
    ])
    return snapshot(results.at(-2)!.results[0] as State, results.at(-1)!.results as Peer[])
  }
  const member = sql('SELECT draw,name FROM peers WHERE room=? AND id=?', room, id)
  // Debit the member's own allowance in place of the previous membership read.
  // Peer fields are fixed here and never taken from the request.
  async function spend(field: 'chat_at' | 'edit_at' | 'control_at', burst: number, spacing: number) {
    const self = await sql(
      `UPDATE peers SET ${field}=CASE WHEN ${field} < ? THEN ? ELSE ${field}+? END
       WHERE room=? AND id=? AND ${field}<=? RETURNING draw,name`,
      now,
      now + spacing,
      spacing,
      room,
      id,
      now + (burst - 1) * spacing,
    ).first<Member>()
    if (self) return self
    requireValue(await member.first<Member>(), 'Join the room first.', 403)
    limited(spacing)
  }
  if (op === 'add' || op === 'chat') {
    // Append to the latest board atomically, even if all guests send at once.
    const draw = op === 'add'
    const self = await (draw ? spend('edit_at', 18, 167) : spend('chat_at', 4, 1000))
    if (draw) requireValue(self.draw, 'The host controls drawing access.', 403)
    const line = draw && shape(body.line)
    if (draw) requireValue(line && validId(body.uid) && isTicker(body.symbol))
    const item = draw
      ? { ...line, id, uid: body.uid, symbol: body.symbol }
      : {
          id,
          name: self.name,
          text: text(body.text, 500),
          at: now,
          uid: validId(body.uid) ? body.uid : crypto.randomUUID(),
        }
    const value = JSON.stringify(item)
    const from = draw ? undefined : body.retryFrom
    if (from !== undefined)
      requireValue(
        typeof from === 'number' && Number.isSafeInteger(from) && from > 0 && validId(body.uid),
      )
    const until = typeof from === 'number' ? from + 80 : Number.MAX_SAFE_INTEGER
    const append = sql(
      `UPDATE rooms SET revision=revision+1,delta=?,board=${appendItem(db, draw)}
      WHERE id=? AND expires>? AND length(CAST(board AS text))+?<240000
      AND EXISTS(SELECT 1 FROM peers WHERE room=? AND id=? AND draw>=?${db.postgres ? ' FOR UPDATE' : ''})
      ${draw ? drawingGuard(db) : chatGuard(db)}
      RETURNING revision`,
      JSON.stringify({ op, item }),
      value,
      room,
      now,
      value.length + 1,
      room,
      id,
      Number(draw),
      ...(draw ? [body.symbol, body.uid] : [until, id, item.uid]),
    )
    const [saved, result] = await db.batch<State>([append, read()])
    const response = changes(result.results[0])
    if (!saved.results.length) {
      const current = await member.first<Member>()
      requireValue(current, 'Join the room first.', 403)
      const state = await sql(
        'SELECT revision,CAST(board AS text) AS board FROM rooms WHERE id=?',
        room,
      ).first<{ revision: number; board: string }>()
      requireValue(state, 'This room has ended.', 410)
      const board: Board = JSON.parse(state.board)
      if (draw) {
        requireValue(current.draw, 'The host controls drawing access.', 403)
        requireValue(board.symbol === body.symbol, 'The chart changed. Try again.', 409)
        if (board.lines.some((l) => l.uid === body.uid)) return response
      } else {
        const existing = board.messages.find((m) => m.id === id && m.uid === item.uid)
        if (existing) {
          requireValue(existing.text === text(body.text, 500), 'Message ID already used.', 409)
          return response
        }
        requireValue(
          state.revision <= until || board.messages.length < 80,
          'Message too old to verify delivery.',
          412,
        )
      }
      throw new Response('Room full. Clear a few drawings first.', { status: 409 })
    }
    return response
  }
  if (op === 'join') {
    const name = text(body.name, 24)
    await admit('join:' + client, shared ? 60 : 16, shared ? 100 : 3000)
    // A bounded cleanup also runs when there are many admissions but few new rooms.
    if (Math.random() < 1 / 16) await cleanup().run()
    // Avoid loading large boards or allocating per-room buckets for invalid links.
    const current = await sql('SELECT host FROM rooms WHERE id=? AND expires>?', room, now).first<{
      host: string
    }>()
    requireValue(current, 'This room has ended or the link has expired.', 410)
    await admit('room:' + room, 20, 1000)
    // Retire stale sessions before counting seats. Always reserve the host's seat.
    const prune = sql(
      'DELETE FROM peers WHERE room=? AND id<>? AND seen<=?',
      room,
      current.host,
      now - 30000,
    )
    const join = sql(
      `INSERT INTO peers(room,id,name,seen) SELECT ?,?,?,?
      WHERE (SELECT count(*) FROM peers WHERE room=?)<12 OR EXISTS(SELECT 1 FROM peers WHERE room=? AND id=?)
      ON CONFLICT(room,id) DO UPDATE SET seen=excluded.seen,linked=0,cursor=NULL,offer=NULL,answer=NULL,trades=NULL,tradeRev=CASE WHEN peers.tradeRev>excluded.seen THEN peers.tradeRev ELSE excluded.seen END`,
      room,
      id,
      name,
      now,
      room,
      room,
      id,
    )
    await guardedWrite(db, 'join:' + room, join, prune)
  }
  const actor =
    op === 'clear' || op === 'undo' || op === 'replace'
      ? await spend('edit_at', 18, 167)
      : op === 'offer' || op === 'answer' || op === 'access' || op === 'view'
        ? await spend('control_at', 24, 250)
        : null
  const self = actor ?? (await member.first<Member>())
  requireValue(self, op === 'join' ? 'This room is full.' : 'Join the room first.', 403)
  const readState = () =>
    sql(
      'SELECT host,revision,CAST(board AS text) AS board FROM rooms WHERE id=? AND expires>?',
      room,
      now,
    ).first<State & { board: string }>()
  let state = await readState()
  requireValue(state, 'This room has ended or the link has expired.', 410)
  const host = state.host === id
  const owner = () => requireValue(host, 'Only the host can do that.', 403)
  switch (op) {
    case 'join':
      break
    case 'end':
      owner()
      await sql('DELETE FROM rooms WHERE id=?', room).run()
      return { ended: true }
    case 'leave':
      requireValue(!host)
      await sql('DELETE FROM peers WHERE room=? AND id=?', room, id).run()
      return { left: true }
    case 'access':
      owner()
      requireValue(body.peer !== id && typeof body.peer === 'string' && typeof body.allow === 'boolean')
      await sql(
        'UPDATE peers SET draw=?,cursor=NULL WHERE room=? AND id=?',
        Number(body.allow),
        room,
        body.peer,
      ).run()
      break
    case 'offer':
      requireValue(!host)
      await sql(
        'UPDATE peers SET offer=?,answer=NULL WHERE room=? AND id=?',
        text(body.sdp, 12000),
        room,
        id,
      ).run()
      return {}
    case 'answer':
      owner()
      await sql(
        'UPDATE peers SET answer=? WHERE room=? AND id=? AND offer=?',
        text(body.sdp, 12000),
        room,
        body.peer,
        body.offer,
      ).run()
      return {}
    default: {
      requireValue(op === 'view' || op === 'undo' || op === 'clear' || op === 'replace')
      if (op === 'undo' || op === 'replace')
        requireValue(self.draw, 'The host controls drawing access.', 403)
      else owner()
      const move = op === 'replace' ? shape(body.line) : undefined
      const rev = op === 'undo' && body.rev === undefined ? 0 : body.rev
      if (op === 'replace') requireValue(move && move.kind !== 'brush' && validId(body.uid))
      if (op === 'replace' || op === 'undo')
        requireValue(typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0)
      // Destructive edits require an unchanged revision and current permission.
      for (let retry = 0; ; retry++) {
        requireValue(state, 'This room has ended.', 410)
        const board: Board = JSON.parse(state.board)
        if (op === 'view') Object.assign(board, view(body))
        else {
          requireValue(board.symbol === body.symbol, 'The chart changed. Try again.', 409)
          if (op === 'clear') board.lines = board.lines.filter((l) => l.symbol !== board.symbol)
          else {
            const i = board.lines.findLastIndex(
              (l) =>
                l.symbol === board.symbol &&
                l.id === id &&
                (body.uid === undefined || l.uid === body.uid),
            )
            if (i === -1 && !move) return { revision: state.revision, board }
            const current = board.lines[i]
            requireValue(current, 'This drawing is no longer editable.', 409)
            if (move) {
              requireValue(current.kind === move.kind && current.text === move.text)
              // Retrying a lost receipt is harmless. A competing edit at the same
              // revision must never be silently overwritten, including on undo.
              if (
                current.rev === Number(rev) + 1 &&
                JSON.stringify(current.points) === JSON.stringify(move.points)
              )
                return { revision: state.revision, board }
            }
            requireValue((current.rev ?? 0) === rev, 'This drawing changed. Try again.', 409)
            if (move) board.lines[i] = { ...current, points: move.points, rev: Number(rev) + 1 }
            else board.lines.splice(i, 1)
          }
        }
        const value = JSON.stringify(board)
        if (move) requireValue(value.length < 240000, 'Room full. Clear a few drawings first.', 409)
        const result = await sql(
          `UPDATE rooms SET revision=revision+1,delta=NULL,board=? WHERE id=? AND revision=?
          AND EXISTS(SELECT 1 FROM peers WHERE room=? AND id=? AND draw=1${db.postgres ? ' FOR UPDATE' : ''})`,
          value,
          room,
          state.revision,
          room,
          id,
        ).run()
        if (result.meta.changes) return { revision: state.revision + 1, board }
        if (op === 'undo' || op === 'replace')
          requireValue((await member.first<Member>())?.draw, 'The host controls drawing access.', 403)
        requireValue(retry < 3, 'Room changed. Try again.', 409)
        state = await readState()
      }
    }
  }
  return snapshot({ ...state, payload: state.board }, (await roster().all<Peer>()).results)
}
