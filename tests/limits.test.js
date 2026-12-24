import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rooms, withFirestore } from './firestore.mjs'

const uuid = () => crypto.randomUUID()
async function fixture(t) {
  const store = await rooms(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  return { ...store, advance: (ms) => (now += ms) }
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

test(
  'parallel chat bursts have independent member budgets, including across rejoin',
  withFirestore,
  async (t) => {
    const { client, create, advance } = await fixture(t)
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
  },
)

test('a room admits a bounded burst of joins and fills its seats once', withFirestore, async (t) => {
  const { client, create, advance } = await fixture(t)
  const { room } = await create()
  const joins = await Promise.allSettled(Array.from({ length: 100 }, () => client(room)('join')))
  assert.deepEqual(statuses(joins), { 200: 11, 403: 9, 429: 80 })
  const other = await create()
  await client(other.room)('join')
  advance(1000)
  await assert.rejects(client(room)('join'), { status: 403 })
})

test('a fresh join evicts stale guests and reserves the host seat', withFirestore, async (t) => {
  const { client, create, advance } = await fixture(t)
  const { room } = await create()
  const stale = client(room)
  await stale('join')
  advance(31000)
  for (let i = 0; i < 11; i++) await client(room)('join')
  await assert.rejects(client(room)('join'), { status: 403 })
  await assert.rejects(stale('sync'), { status: 403 })
})

test('edits, chat and fast cursor updates are isolated', withFirestore, async (t) => {
  const { create } = await fixture(t)
  const { host } = await create()
  const draw = () =>
    host('add', { symbol: 'SOL', uid: uuid(), line: { kind: 'horizontal', points: [[1, 2]] } })
  const outcomes = await Promise.allSettled(Array.from({ length: 20 }, draw))
  assert.deepEqual(statuses(outcomes), { 200: 18, 429: 2 })
  await host('chat', { text: 'test' })
  await host('sync', { cursor: { symbol: 'SOL', p: [1, 2] } })
  await assert.rejects(host('undo', { symbol: 'SOL' }), { status: 429 })
})

test('unknown links are refused without writing anything', withFirestore, async (t) => {
  const { db, client } = await fixture(t)
  const batch = t.mock.method(db, 'batch')
  for (let i = 0; i < 5; i++) await assert.rejects(client(uuid())('join'), { status: 410 })
  assert.equal(batch.mock.callCount(), 0)
})
