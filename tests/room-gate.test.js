import { test } from 'node:test'
import assert from 'node:assert/strict'
import { database } from './db.mjs'
globalThis.__FILES__ = {}
const { default: worker } = await import('../worker/index.ts')
delete globalThis.__FILES__
const uuid = () => crypto.randomUUID()
test('a thousand attempted joins are bounded before storage, and the host can keep working', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const DB = database()
  const query = t.mock.method(DB, 'prepare')
  const secret = uuid()
  async function send(body, ip = '192.0.2.17') {
    return worker.fetch(
      new Request('https://example.org/api/room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify(body),
      }),
      { DB },
    )
  }
  const hostIp = '192.0.2.31'
  const { room } = await (
    await send({ op: 'create', secret, name: 'Host', symbol: 'SOL', frame: '15m' }, hostIp)
  ).json()
  assert.ok(room)
  const flood = async (count, make) => {
    const responses = await Promise.all(Array.from({ length: count }, make))
    const result = {}
    for (const r of responses) {
      if (r.status === 429) assert.ok(Number(r.headers.get('Retry-After')) >= 1)
      result[r.status] = (result[r.status] ?? 0) + 1
    }
    return result
  }
  const admission = await flood(1000, () => send({ op: 'join', secret: uuid(), room, name: 'Viewer' }))
  assert.deepEqual(admission, { 200: 11, 403: 5, 429: 984 })
  const before = query.mock.callCount()
  assert.equal((await send({ op: 'join', secret: uuid(), room, name: 'Viewer' })).status, 429)
  assert.equal(query.mock.callCount(), before)
  assert.deepEqual(await flood(100, () => send({ op: 'chat', secret, room, text: 'test' }, hostIp)), {
    200: 4,
    429: 96,
  })
  const edit = await send(
    {
      op: 'add',
      room,
      secret,
      symbol: 'SOL',
      uid: uuid(),
      line: { kind: 'horizontal', points: [[20, 120]] },
    },
    hostIp,
  )
  assert.equal(edit.status, 200)
  assert.equal((await edit.json()).board.lines.length, 1)
  const pulse = await send({ op: 'sync', room, secret }, hostIp)
  assert.equal((await pulse.json()).people.length, 12)
})
