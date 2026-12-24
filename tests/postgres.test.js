import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { Pool } from 'pg'
import { postgres } from '../server/postgres.ts'
import { roomRequest } from '../worker/rooms.ts'
import { claim } from '../worker/trading.ts'

const connectionString = process.env.WYKLO_TEST_DATABASE_URL
const uuid = () => crypto.randomUUID()

test('PostgreSQL storage', { skip: !connectionString }, async (t) => {
  const url = new URL(connectionString)
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.search)
  assert.equal(url.pathname, '/wyklo_test', 'Use a disposable local wyklo_test database')
  const role = 'wyklo-runtime@test.local'
  const env = {
    ...process.env,
    PGHOST: url.hostname === '[::1]' ? '::1' : url.hostname,
    PGHOSTADDR: undefined,
    PGSERVICE: undefined,
    PGOPTIONS: '-c client_min_messages=warning',
    PGPORT: url.port || '5432',
    PGDATABASE: 'wyklo_test',
    PGUSER: decodeURIComponent(url.username) || process.env.PGUSER,
    PGPASSWORD: decodeURIComponent(url.password) || process.env.PGPASSWORD,
  }
  const migrate = (...args) => execFileSync('psql', ['-Xqw', '-v', 'ON_ERROR_STOP=1', ...args], { env })
  migrate(
    '-c',
    `DO $$ BEGIN CREATE ROLE "wyklo-runtime@test.local" NOLOGIN;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
  )
  // Run the actual operator script twice, then exercise every request as the restricted login.
  for (let i = 0; i < 2; i++) migrate('-v', 'runtime=' + role, '-f', 'infra/gcp/bootstrap.sql')
  const pool = new Pool({
    connectionString,
    options: '-c role=' + role + ' -c search_path=pg_catalog,wyklo',
    max: 8,
  })
  t.after(() => pool.end())
  const db = postgres(pool)

  await t.test('runtime cannot create objects or rewrite ownership and order identity', async () => {
    assert.equal((await pool.query('SELECT current_user')).rows[0].current_user, role)
    for (const sql of [
      'CREATE TABLE wyklo.extra (id text)',
      'CREATE TABLE public.extra (id text)',
      'CREATE TEMP TABLE temp_extra (id text)',
      'ALTER TABLE rooms ADD COLUMN extra text',
      'TRUNCATE TABLE intents',
      'SELECT request, message FROM intents',
      "SELECT nextval('wyklo.peers_rowid_seq')",
      'UPDATE rooms SET host=id WHERE false',
      'UPDATE peers SET room=id WHERE false',
      'UPDATE intents SET fingerprint=id WHERE false',
    ])
      await assert.rejects(pool.query(sql), { code: '42501' })
  })

  await t.test(
    'concurrent dispatch claims serialize per fingerprint and enforce all three unique keys',
    async () => {
      const now = Date.now()
      const order = (fingerprint = uuid()) => ({
        id: uuid(),
        request: uuid(),
        message: uuid(),
        fingerprint,
        started: now,
      })
      const fingerprint = uuid()
      const orders = Array.from({ length: 24 }, () => order(fingerprint))
      const accepted = await Promise.all(orders.map((item) => claim(db, item, now)))
      assert.ok(pool.totalCount > 1)
      assert.equal(accepted.filter(Boolean).length, 1)
      const winner = orders[accepted.indexOf(true)]
      for (const key of ['id', 'message', 'request']) {
        assert.equal(await claim(db, { ...order(), [key]: winner[key] }, now), false)
      }
      assert.equal(await claim(db, order(), now), true)
      assert.equal(await claim(db, order(fingerprint), now + 4000), false)
      await db
        .prepare('UPDATE intents SET completed=? WHERE id=?')
        .bind(now + 10, winner.id)
        .run()
      assert.equal(await claim(db, order(fingerprint), now + 4000), false)
      assert.equal(await claim(db, { ...order(fingerprint), started: now + 4000 }, now + 4000), true)
    },
  )

  await t.test('a failed batch rolls back all preceding statements', async () => {
    const id = uuid()
    const insert = db
      .prepare('INSERT INTO intents(id,request,message,fingerprint,created) VALUES(?,?,?,?,?)')
      .bind(id, uuid(), uuid(), uuid(), Date.now())
    await assert.rejects(db.batch([insert, insert]), { code: '23505' })
    assert.equal(await db.prepare('SELECT id FROM intents WHERE id=?').bind(id).first(), null)
  })

  await t.test('atomic room limits hold under concurrent database clients', async (clock) => {
    const now = Date.now()
    clock.mock.method(Date, 'now', () => now)
    const source = uuid()
    const secret = uuid()
    const create = () =>
      roomRequest(db, { op: 'create', name: 'Host', secret, symbol: 'SOL', frame: '15m' }, source)
    const { room } = await create()
    async function burst(fn, count, allowed) {
      const results = await Promise.allSettled(Array.from({ length: count }, fn))
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, allowed)
      for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.status, 429)
    }
    await burst(create, 12, 3)
    await burst(() => roomRequest(db, { op: 'chat', secret, room, text: 'hi' }), 32, 4)
    const { board } = await roomRequest(db, { op: 'sync', room, secret })
    assert.equal(board.messages.length, 4)
  })
  async function roomPair() {
    const secret = uuid()
    const { room, id } = await roomRequest(
      db,
      {
        op: 'create',
        secret,
        name: 'Host',
        symbol: 'SOL',
        frame: '15m',
      },
      uuid(),
    )
    const client = (key) => (op, data) => roomRequest(db, { room, secret: key, op, ...data })
    const guest = client(uuid())
    const joined = await guest('join', { name: 'Guest' })
    return { host: client(secret), guest, hostId: id, guestId: joined.id }
  }

  await t.test('chat retries deduplicate per sender and stop at the history boundary', async (clock) => {
    const { host, guest, hostId, guestId } = await roomPair()
    let now = Date.now()
    clock.mock.method(Date, 'now', () => now)
    const message = { uid: uuid(), text: 'same ID', retryFrom: 1 }
    await Promise.all([host('chat', message), host('chat', message), guest('chat', message)])
    const saved = await host('sync')
    assert.equal(saved.revision, 3)
    assert.deepEqual(saved.board.messages.map((m) => m.id).sort(), [hostId, guestId].sort())
    assert.ok(saved.board.messages.every((m) => m.uid === message.uid))
    await assert.rejects(host('chat', { ...message, text: 'different' }), { status: 409 })

    for (let i = 0; i < 80; i++) {
      now += 1000
      await guest('chat', { text: 'newer ' + i })
    }
    await assert.rejects(host('chat', message), { status: 412 })
    const after = await host('sync')
    assert.equal(after.revision, 83)
    assert.equal(after.board.messages.length, 80)
    assert.ok(after.board.messages.every((m) => m.uid !== message.uid))
  })

  await t.test(
    'only one correction wins a stroke revision and revocation prevents later writes',
    async () => {
      const { host, guest, guestId } = await roomPair()
      await host('access', { peer: guestId, allow: true })
      const uid = uuid()
      const move = (price, rev = 0) => ({
        uid,
        symbol: 'SOL',
        rev,
        line: {
          kind: 'trend',
          points: [
            [10, price],
            [25, 30],
          ],
        },
      })
      await guest('add', move(20))
      await assert.rejects(host('replace', move(21)), { status: 409 })
      const drafts = [move(22), move(23)]
      const results = await Promise.allSettled(drafts.map((draft) => guest('replace', draft)))
      const winner = results.findIndex((r) => r.status === 'fulfilled')
      assert.notEqual(winner, -1)
      assert.equal(results[1 - winner].reason.status, 409)
      const saved = await guest('replace', drafts[winner])
      assert.equal(saved.revision, 3)
      assert.deepEqual(saved.board.lines, [
        { ...drafts[winner].line, uid, id: guestId, symbol: 'SOL', rev: 1 },
      ])
      await assert.rejects(guest('undo', move(20)), { status: 409 })
      await host('access', { peer: guestId, allow: false })
      await assert.rejects(guest('replace', move(24, 1)), { status: 403 })
      assert.deepEqual((await host('sync')).board, saved.board)
    },
  )

  await t.test('concurrent room edits, revisions, permissions, privacy and capacity', async () => {
    const secret = uuid()
    const { room } = await roomRequest(db, {
      op: 'create',
      secret,
      name: "O'Neil",
      symbol: 'SOL',
      frame: '15m',
    })
    const client = (key) => (op, data) => roomRequest(db, { room, secret: key, op, ...data })
    const host = client(secret)
    const guest = client(uuid())
    const { id } = await guest('join', { name: 'Guest' })
    const drawing = {
      uid: uuid(),
      symbol: 'SOL',
      line: {
        kind: 'trend',
        points: [
          [10, 20],
          [25, 30],
        ],
      },
    }
    await assert.rejects(guest('add', drawing), { status: 403 })
    await host('access', { peer: id, allow: true })
    await Promise.all([guest('add', drawing), guest('add', drawing)])
    const { delta, revision } = await guest('sync', { delta: true, revision: 1 })
    assert.equal(revision, 2)
    assert.equal(delta.item.uid, drawing.uid)
    const message = "A guest's question?"
    await Promise.all([guest('chat', { text: message }), host('add', { ...drawing, uid: uuid() })])
    const full = await host('sync', { delta: true, revision: 2 })
    assert.equal(full.revision, 4)
    assert.equal(full.board.messages[0].text, message)
    assert.equal(full.board.lines.length, 2)
    assert.equal((await guest('undo', { symbol: 'SOL' })).board.lines.length, 1)
    await host('access', { peer: id, allow: false })
    await assert.rejects(guest('add', drawing), { status: 403 })

    const tradeRev = Date.now() + 1
    const trades = [[Math.floor(tradeRev / 60000), 'SOL', true, true]]
    await guest('sync', { trades, tradeRev })
    const peer = async (data) => (await host('sync', data)).people.find((p) => p.id === id)
    assert.deepEqual(JSON.parse((await peer()).trades), trades)
    assert.equal((await peer({ tradeVersions: { [id]: tradeRev } })).trades, null)
    await guest('sync', { trades: [], tradeRev: tradeRev + 1 })
    await guest('sync', { trades, tradeRev })
    assert.equal((await peer()).trades, null)

    const joins = await Promise.allSettled(
      Array.from({ length: 14 }, () => client(uuid())('join', { name: 'Other' })),
    )
    assert.equal(joins.filter((j) => j.status === 'fulfilled').length, 10)
    for (const join of joins) if (join.status === 'rejected') assert.equal(join.reason.status, 403)
    await host('end')
    await assert.rejects(guest('sync'), { status: 410 })
  })
})
