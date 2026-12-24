import { test } from 'node:test'
import assert from 'node:assert/strict'
import { database } from './db.mjs'
import { roomRequest } from '../worker/rooms.ts'

const uuid = () => crypto.randomUUID()
const trend = {
  kind: 'trend',
  points: [
    [10, 20],
    [25, 30],
  ],
}
const add = () => ({ symbol: 'SOL', line: trend, uid: uuid() })
const denied =
  (code = 403) =>
  (e) =>
    e.status === code
const clientFor =
  (db, room) =>
  (secret) =>
  (op, data = {}) =>
    roomRequest(db, { ...data, room, secret, op })
async function setup() {
  const db = database()
  const key = uuid()
  const secret = uuid()
  const { room, host } = await roomRequest(db, {
    op: 'create',
    secret: key,
    name: 'A',
    symbol: 'SOL',
    frame: '15m',
  })
  const request = clientFor(db, room)
  const admin = request(key)
  const guest = request(secret)
  const { id } = await guest('join', { name: 'B' })
  return { admin, guest, host, id, room }
}
test('only the host can grant, revoke, change markets or end a room', async () => {
  const { admin, guest, id } = await setup()
  for (const op of ['access', 'end', 'view', 'add', 'clear', 'undo'])
    await assert.rejects(guest(op, { ...add(), peer: id, allow: true }), denied())
  await guest('chat', { text: 'hello' })
  await admin('access', { peer: id, allow: true })
  const { board } = await guest('add', add())
  assert.equal(board.lines[0].id, id)
  assert.equal(board.messages[0].text, 'hello')
  await admin('access', { peer: id, allow: false })
  await assert.rejects(guest('add', add()), denied())
  await admin('end')
  await assert.rejects(guest('join', { name: 'Guest' }), denied(410))
})
test('concurrent edits merge, undo is scoped, and room drawings stay on their market', async () => {
  const { admin, guest, id, host } = await setup()
  await admin('access', { peer: id, allow: true })
  await Promise.all([guest('add', add()), admin('add', add())])
  const r = await guest('sync')
  assert.equal(r.board.lines.length, 2)
  assert.equal((await guest('sync', { revision: r.revision })).board, null)
  assert.equal((await guest('undo', { symbol: 'SOL' })).board?.lines?.length, 1)
  await admin('view', { symbol: 'BTC', frame: '1h' })
  await assert.rejects(guest('add', add()), denied(409))
  await admin('clear', { symbol: 'BTC' })
  assert.equal((await admin('sync')).board.lines[0].id, host)
})
test('invalid drawings rejected, signaling isolated from other guests', async () => {
  const { admin, guest, id } = await setup()
  await assert.rejects(
    admin('add', { ...add(), line: { kind: 'brush', points: [[null, 1]] } }),
    denied(400),
  )
  await guest('offer', { sdp: 'test' })
  const person = async (who) => (await who('sync')).people.find((p) => p.id === id)
  assert.equal((await person(admin)).offer, 'test')
  assert.equal((await person(guest)).offer, null)
  await admin('answer', { peer: id, offer: 'test', sdp: 'answer' })
  assert.equal((await person(guest)).answer, 'answer')
  assert.equal((await person(admin)).answer, null)
})
test('a fresh tab is a viewer even with the same display name, and a link expires after one day', async (t) => {
  const now = Date.now()
  const db = database()
  const { room, host } = await roomRequest(db, {
    op: 'create',
    secret: uuid(),
    symbol: 'SOL',
    frame: '15m',
    name: 'host',
  })
  const guest = await roomRequest(db, { op: 'join', room, secret: uuid(), name: 'host' })
  assert.notEqual(guest.id, host)
  assert.equal(guest.people.find((p) => p.id === guest.id).draw, 0)
  t.mock.method(Date, 'now', () => now + 86410000)
  await assert.rejects(roomRequest(db, { op: 'join', room, secret: uuid(), name: 'Guest' }), denied(410))
})
test('relay drops preview strokes for viewers and accepts coordinates only', async () => {
  const { admin, guest, id } = await setup()
  await guest('sync', { cursor: { p: [2, 7], symbol: 'SOL', line: trend, privateFields: 'private' } })
  const { people } = await admin('sync')
  assert.deepEqual(JSON.parse(people.find((p) => p.id === id).cursor), { p: [2, 7], symbol: 'SOL' })
})
test('only the host can relay valid viewport changes, even within one millisecond', async (t) => {
  const { admin, guest, id, host } = await setup()
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const viewport = { symbol: 'SOL', frame: '15m', bounds: [1700000000, 1700000900] }
  const cursor = { p: [1700000000, 80], symbol: 'SOL' }
  const peer = (reply, key) => reply.people.find((p) => p.id === key)
  await admin('access', { peer: id, allow: true })
  await admin('sync', { viewport, cursor: null })
  const first = await guest('sync', { viewport, cursor: { ...cursor, viewport, line: trend } })
  assert.deepEqual(JSON.parse(peer(first, host).cursor), { viewport })
  assert.deepEqual(JSON.parse(peer(first, id).cursor), { ...cursor, line: trend })
  await admin('sync', { viewport, cursor })
  const second = peer(await guest('sync'), host)
  assert.ok(second.seen > peer(first, host).seen)
  assert.deepEqual(JSON.parse(second.cursor), { ...cursor, viewport })
  await admin('sync', { viewport: { ...viewport, private: true }, cursor })
  assert.deepEqual(JSON.parse(peer(await guest('sync'), host).cursor), cursor)
})
test('leaving removes drawing access and stops further updates for that session', async () => {
  const { admin, guest, id } = await setup()
  await admin('access', { peer: id, allow: true })
  await guest('leave')
  await assert.rejects(guest('sync'), denied())
  await assert.rejects(guest('add', add()), denied())
  await guest('join', { name: 'B' })
  await assert.rejects(guest('add', add()), denied())
})
test('delta sync returns only the last change and recovers missed revisions', async () => {
  const { admin, guest } = await setup()
  const query = { revision: 1, delta: true }
  const line = add()
  const result = await admin('add', { ...line, ...query })
  assert.equal(result.delta.item.uid, line.uid)
  assert.equal((await guest('sync', query)).delta.item.uid, line.uid)
  assert.equal((await admin('add', { ...line, ...query })).revision, 2)
  await guest('chat', { text: 'here' })
  const update = await guest('sync', { revision: 2, delta: true })
  assert.equal(update.delta.item.text, 'here')
  assert.equal(update.board, undefined)
  assert.equal((await guest('sync', query)).board.lines.length, 1)
  await admin('undo', { symbol: 'SOL' })
  assert.equal((await guest('sync', { revision: 3, delta: true })).board.lines.length, 0)
})
test('a full room can post simultaneous messages and drawings without lost edits', async (t) => {
  const db = database()
  const secret = uuid()
  const { room } = await roomRequest(db, {
    op: 'create',
    name: 'Host',
    secret,
    symbol: 'SOL',
    frame: '15m',
  })
  const client = clientFor(db, room)
  const host = client(secret)
  const guests = Array.from({ length: 11 }, () => client(uuid()))
  for (let i = 0; i < guests.length; i++) {
    const { id } = await guests[i]('join', { name: 'Guest ' + i })
    await host('access', { peer: id, allow: true })
  }
  await assert.rejects(client(uuid())('join', { name: 'Overflow' }), denied())
  const members = [host, ...guests]
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (let i = 0; i < 10; i++) {
    now += 1000
    await Promise.all(members.map((member, n) => member('chat', { text: 'hello ' + n + '-' + i })))
    await Promise.all(members.map((member) => member('add', add())))
  }
  const full = await host('sync')
  assert.equal(full.revision, 241)
  assert.equal(full.board.messages.length, 80)
  assert.equal(new Set(full.board.lines.map((l) => l.uid)).size, 120)
  const delta = await host('sync', { revision: 240, delta: true })
  const size = (data) => Buffer.byteLength(JSON.stringify(data))
  assert.ok(size(delta) < size(full) / 10)
  t.diagnostic(
    '12 people, 120 drawings, 80 messages: full ' +
      size(full) +
      ' bytes, incremental ' +
      size(delta) +
      ' bytes',
  )
})

test('sharing only permits compact markers for yourself. Opt out survives late writes', async () => {
  const { admin, guest, id, host } = await setup()
  const trade = [Math.floor(Date.now() / 60000), 'SOL', true, false]
  const peer = async (params = {}) => (await admin('sync', params)).people.find((p) => p.id === id)
  assert.equal((await peer()).trades, null)
  for (const bad of [
    [...trade, 100],
    { wallet: 'private' },
    [trade[0], 'BTC', 'true', false],
    [1, 'SOL', true, true],
  ])
    await assert.rejects(guest('sync', { trades: [bad], tradeRev: 1 }), denied(400))
  const payload = { trades: [trade], tradeRev: 1, peer: host }
  const r = await guest('sync', payload)
  assert.equal(r.people.find((p) => p.id === host).trades, null)
  assert.deepEqual(JSON.parse((await peer()).trades), [trade])
  assert.equal((await peer({ tradeVersions: { [id]: 1 } })).trades, null)
  await guest('sync', { trades: [], tradeRev: 2 })
  await guest('sync', payload)
  assert.equal((await peer()).trades, null)
  await guest('sync', { ...payload, tradeRev: 3 })
  await guest('join', { name: 'B' })
  assert.equal((await peer()).trades, null)
  await guest('leave')
  assert.equal(await peer(), undefined)
})

test('undo targets the visible stroke across concurrent edits and cannot remove another author’s drawing', async () => {
  const { admin, guest, id } = await setup()
  await admin('access', { peer: id, allow: true })
  const a = add()
  const b = add()
  const c = add()
  await guest('add', a)
  await guest('add', b)
  await admin('add', c)
  const undo = async (uid) => (await guest('undo', { symbol: 'SOL', uid })).board.lines.map((l) => l.uid)
  assert.deepEqual(await undo(a.uid), [b.uid, c.uid])
  assert.deepEqual(await undo(a.uid), [b.uid, c.uid])
  assert.deepEqual(await undo(c.uid), [b.uid, c.uid])
})

test('host undo is personal, only explicit host clear removes guest drawings', async () => {
  const { admin, guest, id } = await setup()
  await admin('access', { peer: id, allow: true })
  await admin('add', add())
  const stroke = add()
  await guest('add', stroke)
  const market = { symbol: stroke.symbol }
  const { board } = await admin('undo', market)
  assert.deepEqual(
    board.lines.map((line) => line.uid),
    [stroke.uid],
  )
  await admin('undo', { ...market, uid: stroke.uid })
  await assert.rejects(guest('clear', market), denied())
  assert.deepEqual((await guest('sync')).board.lines, board.lines)
  assert.deepEqual((await admin('clear', market)).board.lines, [])
})

test('simultaneous chat retries commit once per sender and reject reusing an ID for other text', async () => {
  const { admin, guest, host, id } = await setup()
  const msg = { uid: uuid(), text: 'here', delta: true, revision: 1 }
  const [first, retry] = await Promise.all([admin('chat', msg), admin('chat', msg)])
  assert.equal(first.revision, 2)
  assert.deepEqual(retry, first)
  assert.equal(first.delta.item.id, host)
  await guest('chat', msg)
  const restored = await admin('chat', { ...msg, retryFrom: 1 })
  assert.equal(restored.revision, 3)
  assert.deepEqual(
    restored.board.messages.map((m) => m.id),
    [host, id],
  )
  await assert.rejects(admin('chat', { ...msg, text: 'changed' }), denied(409))
})

test('a retry cannot repost an unconfirmed message after its history rolled off', async (t) => {
  const { admin, guest } = await setup()
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const first = { uid: uuid(), text: 'lost response' }
  await admin('chat', first)
  for (let i = 0; i < 80; i++) {
    now += 1000
    await guest('chat', { text: 'newer ' + i })
  }
  await assert.rejects(admin('chat', { ...first, retryFrom: 1 }), denied(412))
  assert.equal((await admin('sync')).revision, 82)
})
