import { test } from 'node:test'
import assert from 'node:assert/strict'
import { database } from './db.mjs'
import { roomGate } from '../worker/room-gate.ts'
import { roomRequest } from '../worker/rooms.ts'

const uuid = () => crypto.randomUUID()
const market = { symbol: 'SOL', frame: '15m' }
const trend = (price) => ({
  kind: 'trend',
  points: [
    [10, price],
    [20, 40],
  ],
})
const stroke = () => ({ symbol: 'SOL', line: trend(30), uid: uuid() })
const status = (code) => (e) => e.status === code

async function setup() {
  const db = database()
  const key = uuid()
  const { room } = await roomRequest(db, { op: 'create', secret: key, name: 'Host', ...market })
  const request = (secret) => (op, data) => roomRequest(db, { ...data, room, secret, op })
  const host = request(key)
  const guest = request(uuid())
  const { id } = await guest('join', { name: 'Guest' })
  await host('access', { peer: id, allow: true })
  const first = stroke()
  const second = stroke()
  const third = stroke()
  await guest('add', first)
  await guest('add', second)
  await host('add', third)
  const move = { ...first, line: trend(44), rev: 0 }
  return { db, host, guest, id, room, key, move }
}

test('moving a room endpoint preserves authors, order and unrelated changes, including after a lost receipt', async () => {
  const { host, guest, id, move, room, key } = await setup()
  await roomGate('shared', { op: 'replace', room, secret: key })
  const { board: original } = await host('sync')
  await host('chat', { text: 'test' })
  const saved = await guest('replace', {
    ...move,
    revision: 4,
    delta: true,
    line: { ...move.line, id: 'impersonator', uid: uuid(), rev: 77 },
  })
  const expected = { ...original.lines[0], points: move.line.points, rev: 1 }
  assert.deepEqual(saved.board.lines, [expected, ...original.lines.slice(1)])
  assert.equal(saved.board.lines[0].id, id)
  assert.equal(saved.board.messages[0].text, 'test')
  assert.deepEqual(await guest('replace', move), saved)
  assert.deepEqual(
    (await host('sync', { revision: saved.revision - 1, delta: true })).board,
    saved.board,
  )
  await assert.rejects(guest('undo', move), status(409))
  await assert.rejects(guest('replace', { ...move, line: trend(999) }), status(409))
  assert.deepEqual((await guest('sync')).board, saved.board)
  await guest('undo', { ...move, rev: 1 })
  await assert.rejects(guest('replace', { ...move, rev: 1 }), status(409))
  assert.deepEqual((await host('sync')).board.lines, original.lines.slice(1))
})

test('only one writer can change a given stroke revision and other simultaneous changes survive', async () => {
  const { guest, host, move } = await setup()
  const results = await Promise.allSettled([
    guest('replace', move),
    guest('replace', { ...move, line: trend(52) }),
    host('add', stroke()),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 2)
  assert.equal(results.find((r) => r.status === 'rejected').reason.status, 409)
  const { board } = await host('sync')
  assert.equal(board.lines.length, 4)
  assert.equal(board.lines[0].rev, 1)
  assert.ok([44, 52].includes(board.lines[0].points[0][1]))
})

test('wrong author, invalid or missing revisions, changed type, invalid coordinates and changed market are rejected', async () => {
  const { host, guest, move, id } = await setup()
  const { board } = await guest('sync')
  await assert.rejects(host('replace', move), status(409))
  for (const patch of [
    { rev: undefined },
    { rev: null },
    { rev: 0.1 },
    { rev: -1 },
    { rev: '0' },
    { uid: undefined },
    { line: { ...move.line, kind: 'rect' } },
    { line: trend(NaN) },
    { line: trend(Infinity) },
    { line: trend(1e12) },
  ])
    await assert.rejects(guest('replace', { ...move, ...patch }), status(400))
  await host('view', { symbol: 'BTC', frame: '1h' })
  await assert.rejects(guest('replace', move), status(409))
  await host('view', market)
  await host('access', { peer: id, allow: false })
  await assert.rejects(guest('replace', move), status(403))
  assert.deepEqual((await guest('sync')).board, board)
})

test('revoking drawing permission between the read and conditional write cancels a correction', async () => {
  const { db, guest, id, room, move } = await setup()
  const prepare = db.prepare.bind(db)
  let revoked = false
  db.prepare = (sql) => {
    if (!revoked && sql.startsWith('UPDATE rooms SET revision=')) {
      revoked = true
      prepare('UPDATE peers SET draw=0 WHERE room=? AND id=?').bind(room, id).run()
    }
    return prepare(sql)
  }
  await assert.rejects(guest('replace', move), status(403))
  assert.ok(revoked)
  assert.deepEqual((await guest('sync')).board.lines[0].points, trend(30).points)
})
