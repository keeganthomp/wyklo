import assert from 'node:assert/strict'
import { randomBytes, randomUUID as uuid } from 'node:crypto'
import { test } from 'node:test'
import { roomRates } from '../src/shared/limits.ts'
import { signedRooms, paperRooms } from '../server/rooms/access.ts'

const code = () => randomBytes(32).toString('base64url')
const network = '192.0.2.1'
const denied = (status) => (error) =>
  error instanceof Response &&
  error.status === status &&
  error.headers.get('cache-control') === 'no-store'
const throttled = (seconds) => (e) => denied(429)(e) && e.headers.get('retry-after') === String(seconds)
const change = (text) => (text[0] === 'a' ? 'b' : 'a') + text.slice(1)

function setup() {
  const key = code()
  const calls = []
  async function store(body, from) {
    calls.push({ body, from })
    return body.op === 'create' ? { room: uuid(), id: 'host' } : { revision: 1 }
  }
  const instance = (signingKey = key) => signedRooms(store, signingKey)
  const first = instance()
  const create = (secret = uuid()) => first({ op: 'create', secret }, network)
  return { key, calls, first, instance, create }
}

test('room signing fails closed on missing or malformed server configuration', () => {
  const storage = async () => assert.fail()
  for (const value of ['', undefined, code() + '=', ' '.repeat(43), 'a'.repeat(43)]) {
    assert.throws(() => signedRooms(storage, value))
    assert.throws(() => paperRooms(value, storage))
  }
})

test('an unused Paper server shuts down without opening storage', async () => {
  const { close } = paperRooms(code(), async () => assert.fail('unused storage'))
  await close()
})

test('Paper rooms retry a failed open, share one client and never replay failed writes', async () => {
  let opens = 0
  let calls = 0
  let closes = 0
  const { rooms, close } = paperRooms(code(), async () => {
    if (++opens === 1) throw Error('connection failed')
    return {
      async store() {
        if (++calls === 1) throw Error('write failed')
        return { room: uuid() }
      },
      async close() {
        closes++
      },
    }
  })
  const create = () => rooms({ op: 'create', secret: uuid() }, network)
  await assert.rejects(create(), /connection failed/)
  assert.equal(calls, 0)
  await assert.rejects(create(), /write failed/)
  assert.equal(calls, 1)
  await create()
  assert.equal(opens, 2)
  assert.equal(calls, 2)
  await close()
  await assert.rejects(create())
  assert.equal(calls, 2)
  assert.equal(closes, 1)
})

test('simultaneous Paper admissions share a pending open and shutdown drains it', async () => {
  const { key, create } = setup()
  const { room } = await create()
  const started = Promise.withResolvers()
  const connection = Promise.withResolvers()
  let opens = 0
  let calls = 0
  let closes = 0
  const { rooms, close } = paperRooms(key, () => {
    opens++
    started.resolve()
    return connection.promise
  })
  const admissions = Promise.allSettled(
    Array.from({ length: 3 }, () => rooms({ op: 'join', secret: uuid(), room })),
  )
  await started.promise
  const closing = close()
  connection.resolve({
    async store() {
      calls++
    },
    async close() {
      closes++
    },
  })
  await closing
  assert.ok((await admissions).every((result) => result.status === 'rejected'))
  assert.equal(opens, 1)
  assert.equal(calls, 0)
  assert.equal(closes, 1)
})

test('anyone can start a room, but only from a network that can be counted', async () => {
  const { first, calls } = setup()
  const secret = uuid()
  const body = { op: 'create', secret }
  // Without Cloudflare in front, nobody can say whose allowance a room would take.
  for (const unknown of [undefined, '']) await assert.rejects(first(body, unknown), denied(403))
  await assert.rejects(first({ ...body, secret: '-'.repeat(36) }, network), denied(403))
  await assert.rejects(first({ ...body, room: uuid() }, network), denied(403))
  await assert.rejects(first({ ...body, seatToken: code() }, network), denied(403))
  assert.equal(calls.length, 0)
  const { room, seatToken } = await first(body, network)
  const [id] = room.split('.')
  assert.match(room, /^[a-f0-9-]{36}\.\d{13}\.[\w-]{43}$/)
  assert.match(seatToken, /^[\w-]{43}$/)
  assert.deepEqual(calls, [{ body, from: network }])
  assert.deepEqual(await first({ op: 'sync', room, secret, seatToken }), { revision: 1 })
  assert.deepEqual(calls.at(-1).body, { op: 'sync', secret, room: id })
})

test('each network has its own allowance of new rooms, whatever secrets it uses', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { first, create, calls } = setup()
  const { burst, everyMs } = roomRates.create
  await Promise.all(Array.from({ length: burst }, () => create()))
  await assert.rejects(create(), throttled(everyMs / 1000))
  await first({ op: 'create', secret: uuid() }, '198.51.100.7')
  now += everyMs - 1
  await assert.rejects(create(), throttled(1))
  assert.equal(calls.length, burst + 1)
  now++
  await create()
  await assert.rejects(create(), throttled(everyMs / 1000))
})

test('one network with the link cannot use up the way in for everyone else', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { first, create } = setup()
  const { room } = await create()
  const join = (from) => first({ op: 'join', room, secret: uuid() }, from)
  for (let i = 0; i < roomRates.join.burst; i++) await join(network)
  await assert.rejects(join(network), throttled(1))
  await join('198.51.100.7')
})

test('one network cannot flood a room with drawings by taking more seats', async (t) => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { first, create } = setup()
  const { room } = await create()
  async function seat(from) {
    const secret = uuid()
    const { seatToken } = await first({ op: 'join', room, secret }, from)
    return () => first({ op: 'add', room, secret, seatToken }, from)
  }
  const [a, b, c] = await Promise.all([seat(network), seat(network), seat(network)])
  const each = roomRates.draw.burst / 3
  for (const draw of [a, b, c]) for (let i = 0; i < each; i++) await draw()
  await assert.rejects(a(), throttled(1))
  await (
    await seat('198.51.100.7')
  )()
})

test('Paper sheds excess mutations per signed seat before storage and keeps sync independent', async (t) => {
  const start = Date.now()
  let now = start
  t.mock.method(Date, 'now', () => now)
  const calls = []
  const { rooms, close } = paperRooms(code(), async () => ({
    async store(body) {
      calls.push(body.op)
      return body.op === 'create' ? { room: uuid() } : {}
    },
    async close() {},
  }))
  t.after(close)
  const host = uuid()
  const { room, seatToken } = await rooms({ op: 'create', secret: host }, network)
  const send = (op) => rooms({ room, secret: host, seatToken, op })
  async function burst(ops, count) {
    const before = calls.length
    for (let i = 0; i < count; i++) await send(ops[i % ops.length])
    for (const op of ops) await assert.rejects(send(op), throttled(1))
    assert.equal(calls.length, before + count)
  }
  await burst(['chat'], 4)
  await burst(['add', 'replace', 'undo', 'clear'], 18)
  await burst(['view', 'access', 'lock', 'remove'], 24)
  await burst(['sync'], 6)
  await rooms({ op: 'join', room, secret: host })
  // A throttled seat cannot consume the shared room allocation by retrying.
  for (let i = 0; i < 180; i++) await assert.rejects(send('chat'), throttled(1))
  assert.equal(calls.filter((op) => op === 'chat').length, 4)
  const secret = uuid()
  const guest = await rooms({ op: 'join', room, secret })
  const seat = { room, secret, seatToken: guest.seatToken }
  await rooms({ ...seat, op: 'chat' })
  now = start + 75
  await burst(['sync'], 1)
  now = start + 167
  await burst(['add'], 1)
  now = start + 250
  await burst(['view'], 1)
  now = start + 1000
  await burst(['chat'], 1)
  await rooms({ ...seat, op: 'leave' })
  await send('end')
})

test('invites work across replicas and cannot be forged, extended or reused after expiry', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { create, calls, instance } = setup()
  const { room } = await create()
  const [id, expires, signature] = room.split('.')
  assert.equal(Number(expires), now + 86400000)
  const second = instance()
  const join = { op: 'join', room, secret: uuid() }
  for (const invalid of [
    undefined,
    id,
    [room],
    change(room),
    room + '.',
    room.replace(expires, String(Number(expires) + 1)),
    room.replace(signature, change(signature)),
  ])
    await assert.rejects(second({ ...join, room: invalid }), denied(403))
  await assert.rejects(instance(code())(join), denied(403))
  assert.equal(calls.length, 1)
  now = Number(expires) - 1
  const { seatToken } = await second(join)
  assert.deepEqual(calls.at(-1).body, { ...join, room: id })
  now++
  await assert.rejects(second(join), denied(410))
  await assert.rejects(second({ ...join, op: 'sync', seatToken }), denied(410))
  assert.equal(calls.length, 2)
})

test('a guest credential binds to one room and one secret and cannot assume the host seat', async () => {
  const { create, calls, first, instance } = setup()
  const host = uuid()
  const { room, seatToken: hostToken } = await create(host)
  const other = await create(host)
  const secret = uuid()
  const { seatToken } = await instance()({ op: 'join', room, secret })
  assert.match(seatToken, /^[\w-]{43}$/)
  const request = { op: 'chat', room, secret, seatToken, text: 'Hello' }
  for (const patch of [
    { seatToken: undefined },
    { seatToken: change(seatToken) },
    { seatToken: hostToken },
    { secret: host, op: 'access' },
    { room: other.room },
    { op: 'unknown' },
    { op: 'create' },
    { secret: host, seatToken: other.seatToken },
  ])
    await assert.rejects(first({ ...request, ...patch }), denied(403))
  assert.equal(calls.length, 3)
  assert.deepEqual(await first(request), { revision: 1 })
  assert.deepEqual(calls.at(-1).body, { op: 'chat', room: room.split('.')[0], secret, text: 'Hello' })
})

test('each signed room limits joins and aggregate traffic before storage', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { first, create, calls } = setup()
  const secret = uuid()
  const { room, seatToken } = await create(secret)
  const join = (guest = uuid()) => first({ op: 'join', room, secret: guest })
  const sync = () => first({ op: 'sync', room, secret, seatToken })
  // Spend every seat's own allowance to reach the room's.
  const seats = []
  for (let i = 0; i < 20; i++) {
    const guest = uuid()
    seats.push({ room, secret: guest, seatToken: (await join(guest)).seatToken })
  }
  await assert.rejects(join(), throttled(1))
  for (const seat of seats)
    for (const op of ['sync', 'chat']) for (let i = 0; i < 4; i++) await first({ ...seat, op })
  await assert.rejects(sync(), throttled(1))
  assert.equal(calls.length, 181)
  await first({ op: 'join', room: (await create()).room, secret: uuid() })
  now += 1000
  await join()
  await assert.rejects(join(), throttled(1))
  await sync()
})
