import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { Pool } from 'pg'
import { postgres } from '../server/storage/postgres.ts'
import { sqlClaims } from '../server/trading/claims.ts'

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
  const { claim } = sqlClaims(db)

  await t.test('runtime cannot create objects or rewrite ownership and order identity', async () => {
    assert.equal((await pool.query('SELECT current_user')).rows[0].current_user, role)
    for (const sql of [
      'CREATE TABLE wyklo.extra (id text)',
      'CREATE TABLE public.extra (id text)',
      'CREATE TEMP TABLE temp_extra (id text)',
      'ALTER TABLE intents ADD COLUMN extra text',
      'TRUNCATE TABLE intents',
      'SELECT request, message FROM intents',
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
      const accepted = await Promise.all(orders.map((item) => claim(item, now)))
      assert.ok(pool.totalCount > 1)
      assert.equal(accepted.filter(Boolean).length, 1)
      const winner = orders[accepted.indexOf(true)]
      for (const key of ['id', 'message', 'request']) {
        assert.equal(await claim({ ...order(), [key]: winner[key] }, now), false)
      }
      assert.equal(await claim(order(), now), true)
      assert.equal(await claim(order(fingerprint), now + 4000), false)
      await db
        .prepare('UPDATE intents SET completed=? WHERE id=?')
        .bind(now + 10, winner.id)
        .run()
      assert.equal(await claim(order(fingerprint), now + 4000), false)
      assert.equal(await claim({ ...order(fingerprint), started: now + 4000 }, now + 4000), true)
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
})
