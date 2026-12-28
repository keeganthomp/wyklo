import assert from 'node:assert/strict'
import { test } from 'node:test'
import { roomSpending } from '../src/shared/limits.ts'
import { connect, withFirestore } from './firestore.mjs'

const uuid = () => crypto.randomUUID()
const source = () => uuid().replaceAll('-', '')
const market = { symbol: 'SOL', frame: '15m' }
const trend = (price = 30) => ({
  kind: 'trend',
  points: [
    [10, price],
    [20, 40],
  ],
})
const stroke = () => ({ symbol: 'SOL', line: trend(), uid: uuid() })
const denied = (status) => (error) => error instanceof Response && error.status === status

test('Firestore room storage', withFirestore, async (t) => {
  const { Timestamp } = await import('@google-cloud/firestore')
  const { firestoreRooms } = await import('../server/rooms/store.ts')
  const db = await connect()
  const replica = await connect()
  t.after(() => Promise.all([db.terminate(), replica.terminate()]))
  const first = firestoreRooms(db)
  const second = firestoreRooms(replica)
  const create = (sender = source(), handler = first, secret = uuid()) =>
    handler({ op: 'create', name: 'Host', secret, ...market }, sender)
  async function setup() {
    const key = uuid()
    const { room, host: hostId } = await create(source(), first, key)
    function client(secret = uuid(), handler = second) {
      return (op, data) => handler({ ...data, op, room, secret }, '')
    }
    const guestKey = uuid()
    const guest = client(guestKey)
    const { id } = await guest('join', { name: 'Guest' })
    return {
      room,
      hostId,
      id,
      host: client(key, first),
      guest,
      otherReplica: client(guestKey, first),
      client,
    }
  }

  await t.test('access follows the room session across instances and clears on leave', async () => {
    const { host, guest, otherReplica, id, hostId, client, room } = await setup()
    const other = client()
    await assert.rejects(other('sync'), denied(403))
    const joined = await other('join', { name: 'Host' })
    assert.notEqual(joined.id, hostId)
    assert.equal(joined.people.find((p) => p.id === joined.id).draw, 1)
    assert.deepEqual(
      joined.people.map((peer) => peer.name),
      ['Host', 'Guest', 'Guest 2'],
    )
    await host('access', { peer: id, allow: false })
    for (const op of ['access', 'end', 'view', 'add', 'clear', 'undo'])
      await assert.rejects(guest(op, { ...stroke(), ...market, peer: id, allow: true }), denied(403))
    await host('access', { peer: id, allow: true })
    await otherReplica('add', stroke())
    await guest('leave')
    await assert.rejects(otherReplica('sync'), denied(403))
    await guest('join', { name: 'Guest' })
    await assert.rejects(guest('add', stroke()), denied(403))
    await assert.rejects(host('leave'), denied(400))
    await host('end')
    await assert.rejects(guest('sync'), denied(410))
    await assert.rejects(client()('join', { name: 'Late' }), denied(410))
    // Deleting just a Firestore parent leaves its subcollections behind.
    const header = db.collection('rooms').doc(room)
    assert.equal((await header.get()).exists, false)
    for (const name of ['roomBoards', 'roomPeers'])
      assert.ok((await header.collection(name).limit(1).get()).empty)
  })

  await t.test('the same identity has independent permissions and history in two rooms', async () => {
    const secret = uuid()
    const a = await setup()
    const b = await setup()
    const left = a.client(secret, first)
    const right = b.client(secret, second)
    const { id } = await left('join', { name: 'Alice' })
    await a.host('access', { peer: id, allow: true })
    await left('add', stroke())
    await left('chat', { text: 'Room A only' })
    await assert.rejects(right('sync'), denied(403))
    const joined = await right('join', { name: 'Bob' })
    assert.deepEqual(joined.board, { ...market, lines: [], messages: [] })
    await b.host('access', { peer: joined.id, allow: false })
    await assert.rejects(right('add', stroke()), denied(403))
    await right('leave')
    const resumed = await a.client(secret, second)('sync')
    assert.equal(resumed.board.messages[0].name, 'Alice')
    assert.equal(resumed.board.lines[0].id, id)
    assert.equal(resumed.people.find((p) => p.id === id).draw, 1)
  })

  await t.test('an unchanged poll leaves the board and presence documents untouched', async (clock) => {
    const { room, guest, id } = await setup()
    const header = db.collection('rooms').doc(room)
    const peer = header.collection('roomPeers').doc(id)
    const board = header.collection('roomBoards').doc('current')
    const snapshots = () => db.getAll(header, board, peer)
    const initial = await snapshots()
    const joined = initial[2].get('seen')
    let now = joined + 500
    clock.mock.method(Date, 'now', () => now)
    const idle = await guest('sync', { revision: 1, delta: true })
    assert.ok(!idle.board && !idle.delta)
    const after = await snapshots()
    for (const [i, doc] of after.entries()) assert.ok(doc.updateTime.isEqual(initial[i].updateTime))
    const cursor = { p: [10, 22], symbol: 'SOL' }
    await guest('sync', { cursor })
    const moved = await peer.get()
    await guest('sync', { cursor })
    assert.ok((await peer.get()).updateTime.isEqual(moved.updateTime))
    cursor.p[0]++
    await guest('sync', { cursor })
    const changed = await peer.get()
    assert.ok(changed.get('seen') > moved.get('seen'))
    now += 1500
    await guest('sync', { cursor })
    assert.equal((await peer.get()).get('seen'), now)
  })

  await t.test(
    'only the host can publish validated viewport bounds with or without a cursor',
    async () => {
      const { host, guest, id, hostId } = await setup()
      const viewport = { ...market, bounds: [1700000000, 1700000900] }
      const cursor = { symbol: 'SOL', p: [1700000000, 80] }
      const sample = (reply, peer) => JSON.parse(reply.people.find((p) => p.id === peer).cursor)
      await host('sync', { cursor: null, viewport })
      const reply = await guest('sync', { cursor: { ...cursor, viewport }, viewport })
      assert.deepEqual(sample(reply, id), cursor)
      assert.deepEqual(sample(reply, hostId), { viewport })
      await host('sync', { cursor, viewport })
      assert.deepEqual(sample(await guest('sync'), hostId), { ...cursor, viewport })
      await host('sync', { cursor, viewport: { ...viewport, private: true } })
      assert.deepEqual(sample(await guest('sync'), hostId), cursor)
    },
  )

  await t.test('concurrent polls read the header and each seat once per instance', async (scope) => {
    const { host, otherReplica, client, id } = await setup()
    const callers = [host, otherReplica]
    const run = db.runTransaction.bind(db)
    let reads = 0
    // Count documents requested from the emulator, independent of SDK RPC batching.
    scope.mock.method(db, 'runTransaction', (fn, options) =>
      run(
        (tx) =>
          fn({
            get(ref) {
              reads++
              return tx.get(ref)
            },
            getAll(...refs) {
              reads += refs.length
              return tx.getAll(...refs)
            },
          }),
        options,
      ),
    )
    for (const n of [2, 6, 12]) {
      while (callers.length < n) {
        const next = client(uuid(), first)
        await next('join', { name: 'Viewer' })
        callers.push(next)
      }
      reads = 0
      const responses = await Promise.all(callers.map((c) => c('sync', { revision: 1 })))
      assert.equal(reads, n + 1)
      assert.equal(new Set(responses.map((r) => r.id)).size, n)
      scope.diagnostic(`${n} simultaneous polls requested ${reads} documents`)
    }
    await otherReplica('offer', { sdp: 'private offer' })
    await host('chat', { text: 'Latest' })
    reads = 0
    const [owner, viewer] = await Promise.all([
      host('sync', { revision: 2 }),
      callers[2]('sync', { revision: 1, delta: true }),
      assert.rejects(client(uuid(), first)('sync'), denied(403)),
    ])
    assert.equal(reads, 14)
    assert.equal(owner.board, null)
    assert.equal(viewer.delta.item.text, 'Latest')
    assert.equal(owner.people.find((p) => p.id === id).offer, 'private offer')
    assert.equal(viewer.people.find((p) => p.id === id).offer, null)
  })

  await t.test('a busy room reads once per seat interval however many people poll', async (scope) => {
    const { host, otherReplica } = await setup()
    const read = scope.mock.method(db, 'runTransaction')
    const started = performance.now()
    async function poll(call) {
      for (let i = 0; i < 6; i++) await call('sync', { revision: 1 })
    }
    await Promise.all([host, otherReplica, host, otherReplica].map(poll))
    const allowed = 1 + Math.ceil((performance.now() - started) / 75)
    assert.ok(
      read.mock.callCount() <= allowed,
      read.mock.callCount() + ' reads, ' + allowed + ' allowed',
    )
    assert.ok(read.mock.callCount() < 12)
  })

  await t.test('a revoked drawing preview cannot commit from a prior snapshot', async (scope) => {
    const { host, guest, id } = await setup()
    await host('access', { peer: id, allow: true })
    const run = replica.runTransaction.bind(replica)
    let firstRead = true
    scope.mock.method(replica, 'runTransaction', async (...args) => {
      const result = await run(...args)
      if (firstRead) {
        firstRead = false
        await host('access', { peer: id, allow: false })
        // A poll arriving during another request must take its own fresh snapshot.
        const current = await guest('sync', { revision: 1 })
        assert.equal(current.people.find((p) => p.id === id).draw, 0)
      }
      return result
    })
    const cursor = { symbol: 'SOL', p: [1, 2] }
    const response = await guest('sync', { cursor: { ...cursor, line: trend() } })
    const self = response.people.find((p) => p.id === id)
    assert.equal(self.draw, 0)
    assert.deepEqual(JSON.parse(self.cursor), cursor)
  })

  await t.test('concurrent joins cannot claim the same final seat or evict a stale host', async () => {
    const { client, host, guest, room, hostId, id } = await setup()
    for (let i = 0; i < 9; i++) await client()('join', { name: 'Seat ' + i })
    const race = await Promise.allSettled(
      [first, second].map((handler) => client(uuid(), handler)('join', { name: 'Last' })),
    )
    assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
    assert.equal(race.find((r) => r.status === 'rejected').reason.status, 403)
    assert.equal((await guest('join', { name: 'Guest' })).people.length, 12)
    const peer = (key) => db.doc('rooms/' + room + '/roomPeers/' + key)
    const stale = { seen: Date.now() - 31000 }
    await peer(hostId).update(stale)
    await assert.rejects(client()('join', { name: 'No seat' }), denied(403))
    await peer(id).update(stale)
    await client()('join', { name: 'Reuse' })
    await assert.rejects(guest('sync'), denied(403))
    assert.equal((await host('sync')).people.length, 12)
  })

  await t.test(
    'concurrent appends merge, one-step sync sends a delta and skipped revisions recover',
    async () => {
      const { host, guest, id, otherReplica } = await setup()
      await host('access', { peer: id, allow: true })
      const drawing = stroke()
      const query = { delta: true, revision: 1 }
      await Promise.all([guest('add', drawing), otherReplica('add', drawing)])
      const single = await host('sync', query)
      assert.equal(single.revision, 2)
      assert.equal(single.delta.item.uid, drawing.uid)
      assert.equal(single.board, undefined)
      const current = await guest('sync', { revision: 2 })
      assert.ok(!current.board && !current.delta)
      await Promise.all([guest('chat', { text: 'Hello' }), host('add', stroke())])
      const full = await guest('sync', { ...query, revision: 2 })
      assert.equal(full.revision, 4)
      assert.equal(full.board.messages[0].text, 'Hello')
      assert.equal(full.board.lines.length, 2)
      await host('undo', { symbol: 'SOL', uid: drawing.uid })
      assert.equal((await guest('sync')).board.lines.length, 2)
      await host('view', { symbol: 'BTC', frame: '1h' })
      await assert.rejects(guest('add', stroke()), denied(409))
      assert.equal((await host('clear', { symbol: 'BTC' })).board.lines.length, 2)
      await host('view', market)
      assert.deepEqual((await host('clear', market)).board.lines, [])
    },
  )

  await t.test('one replacement wins, stale or revoked edits cannot change a stroke', async () => {
    const { host, guest, id, otherReplica } = await setup()
    await host('access', { peer: id, allow: true })
    const line = stroke()
    await guest('add', line)
    const drafts = [41, 42].map((price) => ({ ...line, line: trend(price), rev: 0 }))
    await assert.rejects(host('replace', drafts[0]), denied(409))
    await assert.rejects(guest('replace', { ...drafts[0], rev: -1 }), denied(400))
    const results = await Promise.allSettled([
      guest('replace', drafts[0]),
      otherReplica('replace', drafts[1]),
    ])
    const winner = results.findIndex((result) => result.status === 'fulfilled')
    assert.notEqual(winner, -1)
    assert.equal(results[1 - winner].reason.status, 409)
    const retry = await guest('replace', drafts[winner])
    assert.equal(retry.revision, 3)
    assert.deepEqual(retry.board.lines, [
      { ...drafts[winner].line, rev: 1, uid: line.uid, id, symbol: line.symbol },
    ])
    await assert.rejects(guest('undo', drafts[0]), denied(409))
    await host('access', { peer: id, allow: false })
    await assert.rejects(guest('replace', { ...drafts[0], rev: 1 }), denied(403))
    assert.deepEqual((await host('sync')).board, retry.board)
  })

  await t.test(
    'replay preserves chat and ink order across instances and resets on a board edit',
    async () => {
      const { host, guest, otherReplica, room } = await setup()
      const query = { revision: 1, delta: true, replay: true }
      const a = stroke()
      const b = stroke()
      const c = { text: 'Gap', uid: uuid() }
      await host('add', a)
      await guest('chat', c)
      const appended = await host('add', { ...b, ...query })
      assert.deepEqual(
        appended.deltas.map((d) => d.item.uid),
        [a.uid, c.uid, b.uid],
      )
      assert.equal(appended.board, undefined)
      assert.deepEqual((await guest('sync', query)).deltas, appended.deltas)
      assert.deepEqual((await otherReplica('chat', { ...query, ...c })).deltas, appended.deltas)
      const legacy = await guest('sync', { ...query, replay: false })
      assert.equal(legacy.board.lines.length, 2)
      assert.equal(legacy.deltas, undefined)
      // During a rolling deployment an older writer can leave stale replay metadata.
      const board = db.doc(`rooms/${room}/roomBoards/current`)
      await board.update({ 'replay.revision': 3 })
      assert.deepEqual((await guest('sync', query)).board, legacy.board)
      assert.equal((await guest('sync', { ...query, revision: 3 })).delta.item.uid, b.uid)
      await host('undo', { uid: b.uid, symbol: 'SOL' })
      await guest('chat', { text: 'After undo' })
      const reset = await guest('sync', { ...query, revision: 4 })
      assert.equal(reset.board.lines.length, 1)
      assert.equal(reset.deltas, undefined)
      const single = await guest('sync', { ...query, revision: 5 })
      assert.equal(single.delta.item.text, 'After undo')
    },
  )

  await t.test(
    'chat limits persist across replicas and rejoins without blocking other members',
    async (clock) => {
      const { host, guest, otherReplica } = await setup()
      let now = Date.now()
      clock.mock.method(Date, 'now', () => now)
      const send = (actor) => actor('chat', { uid: uuid(), text: 'Hello' })
      for (let i = 0; i < 4; i++) await send(guest)
      await otherReplica('join', { name: 'Guest' })
      const throttled = (e) => denied(429)(e) && e.headers.get('retry-after') === '1'
      await assert.rejects(send(otherReplica), throttled)
      await send(host)
      now += 1000
      await send(otherReplica)
      await assert.rejects(send(guest), throttled)
      assert.equal((await host('sync')).board.messages.length, 6)
    },
  )

  await t.test('chat retries are scoped to author and history window', async () => {
    const { host, guest, otherReplica, id, hostId, room } = await setup()
    const message = { text: 'hello', uid: uuid(), retryFrom: 1 }
    await Promise.all([guest('chat', message), otherReplica('chat', message)])
    await host('chat', message)
    const saved = await host('sync')
    assert.equal(saved.revision, 3)
    assert.deepEqual(
      saved.board.messages.map((item) => item.id),
      [id, hostId],
    )
    await assert.rejects(guest('chat', { ...message, text: 'changed' }), denied(409))
    // Reset only the sender's quota between bursts. Mocking the global clock
    // would also shift gRPC deadlines while advancing through the chat history.
    const sender = db.doc('rooms/' + room + '/roomPeers/' + hostId)
    for (let i = 0; i < 80; i++) {
      if (i % 4 === 0) await sender.update({ chatAt: 0 })
      await host('chat', { text: 'later ' + i })
    }
    await assert.rejects(guest('chat', message), denied(412))
    const latest = await host('sync')
    assert.equal(latest.revision, 83)
    assert.equal(latest.board.messages.length, 80)
    assert.ok(latest.board.messages.every((item) => item.uid !== message.uid))
    const replay = { delta: true, replay: true, revision: latest.revision - 16 }
    const recent = await guest('sync', replay)
    assert.deepEqual(
      recent.deltas.map((d) => d.item),
      latest.board.messages.slice(-16),
    )
    const gap = await guest('sync', { ...replay, revision: replay.revision - 1 })
    assert.deepEqual(gap.board, latest.board)
  })

  await t.test(
    'relay protects signaling, strips private fields and respects marker opt-out',
    async () => {
      const { host, id, guest, client, otherReplica } = await setup()
      const observer = client()
      await observer('join', { name: 'Viewer' })
      const peer = async (who, data) => (await who('sync', data)).people.find((p) => p.id === id)
      await guest('offer', { sdp: 'offer' })
      assert.equal((await peer(host)).offer, 'offer')
      assert.equal((await peer(observer)).offer, null)
      await host('answer', { peer: id, offer: 'old', sdp: 'wrong' })
      assert.equal((await peer(guest)).answer, null)
      await host('answer', { peer: id, offer: 'offer', sdp: 'answer' })
      assert.equal((await peer(guest)).answer, 'answer')
      assert.equal((await peer(observer)).answer, null)
      await host('access', { peer: id, allow: false })
      const cursor = { p: [1, 80], symbol: 'SOL' }
      await guest('sync', { cursor: { ...cursor, line: trend(), extra: 'private' } })
      assert.deepEqual(JSON.parse((await peer(host)).cursor), cursor)
      await host('access', { peer: id, allow: true })
      await guest('sync', { cursor: { ...cursor, line: trend() } })
      assert.deepEqual(JSON.parse((await peer(host)).cursor).line, trend())
      await host('access', { peer: id, allow: false })
      assert.equal((await peer(host)).cursor, null)
      const trades = [[Math.floor(Date.now() / 60000), 'SOL', true, true]]
      const tradeRev = Date.now()
      await assert.rejects(guest('sync', { trades: [[...trades[0], 200]], tradeRev }), denied(400))
      await guest('sync', { trades, tradeRev })
      assert.deepEqual(JSON.parse((await peer(host)).trades), trades)
      assert.equal((await peer(host, { tradeVersions: { [id]: tradeRev } })).trades, null)
      await guest('sync', { trades: [], tradeRev: tradeRev + 1 })
      await guest('sync', { trades, tradeRev })
      assert.equal((await peer(host)).trades, null)
      // Race the older and newer publication on different application instances.
      await Promise.all([
        guest('sync', { trades, tradeRev: tradeRev + 2 }),
        otherReplica('sync', { trades: [], tradeRev: tradeRev + 3 }),
      ])
      assert.equal((await peer(host)).trades, null)
    },
  )

  await t.test('removing someone ends their seat, takes their posts and closes the room', async () => {
    const { host, guest, otherReplica, id, client, room } = await setup()
    const friend = client()
    const { id: friendId } = await friend('join', { name: 'Friend' })
    await host('access', { peer: id, allow: true })
    await guest('add', stroke())
    await guest('chat', { text: 'Spam' })
    await friend('chat', { text: 'Hello' })
    for (const op of ['remove', 'lock'])
      await assert.rejects(guest(op, { peer: friendId, locked: true }), denied(403))
    await assert.rejects(host('remove', { peer: (await host('sync')).host }), denied(400))
    const reply = await host('remove', { peer: id })
    assert.equal(reply.locked, true)
    assert.deepEqual(reply.board.lines, [])
    assert.deepEqual(
      reply.board.messages.map((m) => m.text),
      ['Hello'],
    )
    assert.ok(!reply.people.some((p) => p.id === id))
    // Everyone else gets the cleaned board, even when they were only one change behind.
    const seen = await friend('sync', { revision: reply.revision - 1, delta: true, replay: true })
    assert.deepEqual(seen.board, reply.board)
    // The same seat is refused on either server, and a new one finds the room closed.
    for (const seat of [guest, otherReplica]) {
      await assert.rejects(seat('sync'), denied(410))
      await assert.rejects(seat('chat', { text: 'Again' }), denied(410))
      await assert.rejects(seat('join', { name: 'Guest' }), denied(410))
    }
    await assert.rejects(client()('join', { name: 'Guest' }), denied(403))
    // Someone who dropped out keeps their place while the room is closed.
    await db.doc(`rooms/${room}/roomPeers/${friendId}`).update({ seen: Date.now() - 60000 })
    assert.equal((await friend('join', { name: 'Friend' })).id, friendId)
    assert.equal((await host('lock', { locked: false })).locked, false)
    await client()('join', { name: 'Newcomer' })
    await assert.rejects(guest('join', { name: 'Guest' }), denied(410))
    await assert.rejects(host('lock', { locked: 'no' }), denied(400))
  })

  await t.test('one network cannot spend without end on rooms', async (scope) => {
    const { room } = await setup()
    const now = Date.now()
    scope.mock.method(Date, 'now', () => now)
    // Even requests refused for their contents count, and nothing reaches storage after.
    const status = (network) =>
      first({ op: 'end', room: 'bad', secret: uuid() }, network).then(assert.fail, (e) => e.status)
    const most = roomSpending.networkPerDay / roomSpending.perWrite
    let sent = 0
    while (sent < most && (await status('greedy')) !== 429) sent++
    assert.ok(sent > 100 && sent < most)
    const join = (network) => first({ op: 'join', name: 'Guest', room, secret: uuid() }, network)
    await assert.rejects(join('greedy'), denied(429))
    await join('neighbor')
  })

  await t.test('expiry blocks all access before asynchronous database cleanup', async () => {
    const { room, id, host, guest, client } = await setup()
    const header = db.collection('rooms').doc(room)
    const expiry = (await header.get()).get('expiresAt')
    assert.ok(Math.abs(expiry.toMillis() - Date.now() - 86400000) < 30000)
    for (const path of ['roomBoards/current', 'roomPeers/' + id]) {
      const child = await db.doc(header.path + '/' + path).get()
      assert.ok(child.get('expiresAt').isEqual(expiry))
    }
    await header.update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) })
    await assert.rejects(guest('sync'), denied(410))
    await assert.rejects(host('add', stroke()), denied(410))
    await assert.rejects(client()('join', { name: 'Late' }), denied(410))
  })

  await t.test('untrusted input is refused', async () => {
    await assert.rejects(create(source(), first, 'bad'), denied(400))
    const { host } = await setup()
    await assert.rejects(host('add', { ...stroke(), line: trend(Infinity) }), denied(400))
    await assert.rejects(host('sync', { tradeVersions: { 'bad/path': 1 } }), denied(400))
    await assert.rejects(host('access', { peer: '../bad', allow: true }), denied(400))
  })
})
