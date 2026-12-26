import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rooms, withFirestore } from './firestore.mjs'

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
async function setup(t) {
  const { pair } = await rooms(t)
  const { host: admin, hostId: host, ...rest } = await pair()
  return { admin, host, ...rest }
}
test(
  'everyone draws until the host stops someone, and coming back as someone new changes nothing',
  withFirestore,
  async (t) => {
    const { create, client } = await rooms(t)
    const { room, host } = await create()
    const guest = client(room)
    const { id, viewOnly } = await guest('join')
    assert.equal(viewOnly, false)
    assert.equal((await guest('add', add())).revision, 2)
    await assert.rejects(guest('access', { allow: false }), denied())
    assert.equal((await host('access', { peer: id, allow: false })).viewOnly, true)
    await assert.rejects(guest('add', add()), denied())
    // A new tab, or leaving and joining again, is a new seat.
    await assert.rejects(async () => {
      const again = client(room)
      await again('join')
      await again('add', add())
    }, denied())
    await guest('leave')
    assert.equal((await guest('join')).viewOnly, true)
    await assert.rejects(guest('add', add()), denied())
    assert.equal((await host('access', { allow: true })).viewOnly, false)
    const late = client(room)
    await late('join')
    assert.ok((await late('add', add())).revision)
  },
)
test('a room starts with the drawings its host already had', withFirestore, async (t) => {
  const { create, client } = await rooms(t)
  const { room, hostId } = await create({ lines: [trend, { ...trend, uid: 'x', id: 'someone' }] })
  const { board } = await client(room)('join')
  assert.equal(board.lines.length, 2)
  for (const line of board.lines) {
    assert.deepEqual([line.id, line.symbol, line.points], [hostId, 'SOL', trend.points])
    assert.match(line.uid, /^[\da-f-]{36}$/)
  }
  await assert.rejects(create({ lines: 'none' }), denied(400))
  await assert.rejects(create({ lines: [{ kind: 'trend', points: [[1, 2]] }] }), denied(400))
  await assert.rejects(create({ lines: Array.from({ length: 251 }, () => trend) }), denied(400))
})
test('a host who comes back is still the host', withFirestore, async (t) => {
  const { create } = await rooms(t)
  const { host, hostId } = await create()
  const back = await host('join', { name: 'Guest' })
  assert.equal(back.host, back.id)
  assert.equal(back.id, hostId)
  assert.equal(back.people[0].name, 'Host')
})
test('guests cannot fill a room so full that the host or the chat stops', withFirestore, async (t) => {
  const { create, client } = await rooms(t)
  const { room, host } = await create()
  // The longest stroke a browser may send.
  const points = Array.from({ length: 1024 }, (_, i) => [1766700000.123456 + i, 49327.123456789 + i])
  const heavy = () => ({ symbol: 'SOL', line: { kind: 'brush', points }, uid: uuid() })
  let refused = 0
  for (let n = 0; n < 4; n++) {
    const guest = client(room)
    await guest('join')
    for (let i = 0; i < 4; i++) {
      await guest('add', heavy()).catch((e) => (assert.equal(e.status, 409), refused++))
    }
  }
  assert.ok(refused > 8)
  const chatter = client(room)
  await chatter('join')
  assert.ok((await chatter('chat', { text: 'Still here' })).revision)
  assert.ok((await host('add', add())).revision)
})
test('only the host can grant, revoke, change markets or end a room', withFirestore, async (t) => {
  const { admin, guest, id } = await setup(t)
  await admin('access', { peer: id, allow: false })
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
test(
  'concurrent edits merge, undo is scoped, and room drawings stay on their market',
  withFirestore,
  async (t) => {
    const { admin, guest, id, host } = await setup(t)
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
  },
)
test('invalid drawings rejected, signaling isolated from other guests', withFirestore, async (t) => {
  const { admin, guest, id } = await setup(t)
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
test('a fresh tab is a guest even with the same display name', withFirestore, async (t) => {
  const { create, client } = await rooms(t)
  const { room, hostId } = await create({ name: 'host' })
  const guest = await client(room)('join', { name: 'host' })
  assert.notEqual(guest.id, hostId)
  assert.equal(guest.people.find((p) => p.id === guest.id).draw, 1)
})
test(
  'relay drops preview strokes for viewers and accepts coordinates only',
  withFirestore,
  async (t) => {
    const { admin, guest, id } = await setup(t)
    await admin('access', { peer: id, allow: false })
    await guest('sync', { cursor: { p: [2, 7], symbol: 'SOL', line: trend, privateFields: 'private' } })
    const { people } = await admin('sync')
    assert.deepEqual(JSON.parse(people.find((p) => p.id === id).cursor), { p: [2, 7], symbol: 'SOL' })
  },
)
test(
  'only the host can relay valid viewport changes, even within one millisecond',
  withFirestore,
  async (t) => {
    const { admin, guest, id, host } = await setup(t)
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
  },
)
test('leaving stops drawing and further updates for that session', withFirestore, async (t) => {
  const { admin, guest, id } = await setup(t)
  await admin('access', { peer: id, allow: false })
  await guest('leave')
  await assert.rejects(guest('sync'), denied())
  await assert.rejects(guest('add', add()), denied())
  await guest('join', { name: 'B' })
  await assert.rejects(guest('add', add()), denied())
})
test(
  'delta sync returns only the last change and recovers missed revisions',
  withFirestore,
  async (t) => {
    const { admin, guest } = await setup(t)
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
  },
)
test(
  'a full room can post simultaneous messages and drawings without lost edits',
  withFirestore,
  async (t) => {
    const { create, client } = await rooms(t)
    const { room, host } = await create()
    const guests = Array.from({ length: 11 }, () => client(room))
    for (let i = 0; i < guests.length; i++) {
      const { id } = await guests[i]('join', { name: 'Guest ' + i })
      await host('access', { peer: id, allow: true })
    }
    await assert.rejects(client(room)('join', { name: 'Overflow' }), denied())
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
  },
)

test(
  'sharing only permits compact markers for yourself. Opt out survives late writes',
  withFirestore,
  async (t) => {
    const { admin, guest, id, host } = await setup(t)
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
  },
)

test(
  'undo targets the visible stroke across concurrent edits and cannot remove another author’s drawing',
  withFirestore,
  async (t) => {
    const { admin, guest, id } = await setup(t)
    await admin('access', { peer: id, allow: true })
    const a = add()
    const b = add()
    const c = add()
    await guest('add', a)
    await guest('add', b)
    await admin('add', c)
    const undo = async (uid) =>
      (await guest('undo', { symbol: 'SOL', uid })).board.lines.map((l) => l.uid)
    assert.deepEqual(await undo(a.uid), [b.uid, c.uid])
    assert.deepEqual(await undo(a.uid), [b.uid, c.uid])
    assert.deepEqual(await undo(c.uid), [b.uid, c.uid])
  },
)

test(
  'host undo is personal, only explicit host clear removes guest drawings',
  withFirestore,
  async (t) => {
    const { admin, guest, id } = await setup(t)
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
  },
)

test(
  'simultaneous chat retries commit once per sender and reject reusing an ID for other text',
  withFirestore,
  async (t) => {
    const { admin, guest, host, id } = await setup(t)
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
  },
)
