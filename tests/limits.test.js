import assert from 'node:assert/strict'
import { test } from 'node:test'
import { database } from './db.mjs'
import { roomRequest } from '../worker/rooms.ts'

const uuid = () => crypto.randomUUID()
function fixture(t) {
  const db = database()
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const create = (source = 'one') =>
    roomRequest(db, { op: 'create', name: 'Host', secret: uuid(), symbol: 'SOL', frame: '15m' }, source)
  const client =
    (room, source = 'one', secret = uuid()) =>
    (op, data = {}) =>
      roomRequest(db, { room, op, secret, name: 'Guest', ...data }, source)
  return { db, client, create, advance: (ms) => (now += ms) }
}

function statuses(results) {
  const counts = {}
  for (const result of results) {
    const status = result.status === 'fulfilled' ? 200 : result.reason.status
    if (status === 429) assert.ok(Number(result.reason.headers.get('retry-after')) >= 1)
    counts[status] = (counts[status] || 0) + 1
  }
  return counts
}

test('parallel chat bursts have independent member budgets, including across rejoin', async (t) => {
  const { client, create, advance } = fixture(t)
  const { room } = await create()
  const a = client(room)
  const b = client(room)
  await a('join')
  await b('join')
  const results = await Promise.allSettled(
    Array.from({ length: 100 }, () => a('chat', { text: 'hello' })),
  )
  assert.deepEqual(statuses(results), { 200: 4, 429: 96 })
  await a('join')
  await assert.rejects(a('chat', { text: 'hi' }), { status: 429 })
  await b('chat', { text: 'hello too' })
  advance(1000)
  const result = await a('chat', { text: 'hi' })
  assert.equal(result.board.messages.length, 6)
  await assert.rejects(a('chat', { text: 'again' }), { status: 429 })
})

test('create and join quotas survive identity rotation and clean up old keys', async (t) => {
  const { db, client, create, advance } = fixture(t)
  const { room } = await create()
  await Promise.all([create(), create(), create()])
  await assert.rejects(create(), { status: 429 })
  const joins = await Promise.allSettled(Array.from({ length: 100 }, () => client(room)('join')))
  assert.deepEqual(statuses(joins), { 200: 11, 403: 5, 429: 84 })
  const distributed = await Promise.allSettled(
    Array.from({ length: 10 }, (_, i) => client(room, 'source' + i)('join')),
  )
  assert.deepEqual(statuses(distributed), { 403: 4, 429: 6 })
  advance(200000)
  await create('new')
  const counts = await db.prepare('SELECT count(*) as n FROM room_limits').bind().first()
  assert.equal(counts.n, 1)
})

test('a fresh join evicts stale guests and reserves the host seat', async (t) => {
  const { client, create, advance } = fixture(t)
  const { room } = await create()
  const stale = client(room)
  await stale('join')
  advance(31000)
  for (let i = 0; i < 11; i++) await client(room)('join')
  await assert.rejects(client(room)('join'), { status: 403 })
  await assert.rejects(stale('sync'), { status: 403 })
})

test('edits, chat and fast cursor updates are isolated', async (t) => {
  const { client, db } = fixture(t)
  const secret = uuid()
  const { room } = await roomRequest(db, {
    op: 'create',
    name: 'Host',
    symbol: 'SOL',
    frame: '15m',
    secret,
  })
  const host = client(room, 'one', secret)
  const draw = () =>
    host('add', { symbol: 'SOL', uid: uuid(), line: { kind: 'horizontal', points: [[1, 2]] } })
  const outcomes = await Promise.allSettled(Array.from({ length: 20 }, draw))
  assert.deepEqual(statuses(outcomes), { 200: 18, 429: 2 })
  await host('chat', { text: 'test' })
  await host('sync', { cursor: { symbol: 'SOL', p: [1, 2] } })
  await assert.rejects(host('undo', { symbol: 'SOL' }), { status: 429 })
})

test('unknown links cannot allocate arbitrary per-room budgets', async (t) => {
  const { db, client } = fixture(t)
  for (let i = 0; i < 5; i++) await assert.rejects(client(uuid())('join'), { status: 410 })
  const keys = await db.prepare('SELECT bucket FROM room_limits').bind().all()
  assert.deepEqual(
    keys.results.map((r) => r.bucket),
    ['join:one'],
  )
})
