import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { feedbackApi, feedbackStore } from '../server/feedback.ts'
import { createAppServer } from '../server/http.ts'
import { feedback as limits } from '../src/shared/limits.ts'
import { connect, withFirestore } from './firestore.mjs'

const note = (message, headers) =>
  new Request('https://example.test/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ message }),
  })

test('feedback keeps valid messages and names repeats the same', async () => {
  const saved = []
  const api = feedbackApi(async (...entry) => saved.push(entry))
  assert.equal((await api(note(' Love  it\n'), 'a')).status, 204)
  assert.equal((await api(note('love it'), 'b')).status, 204)
  assert.equal(saved[0][1], 'Love  it')
  assert.equal(saved[0][0], saved[1][0])
  for (const [i, message] of ['  ', 5, undefined, 'x'.repeat(limits.characters + 1)].entries())
    assert.equal((await api(note(message), 'bad' + i)).status, 400)
  assert.equal((await api(note('x'.repeat(9000)), 'long')).status, 413)
  assert.equal((await api(note('Hi', { 'content-type': 'text/plain' }), 'form')).status, 415)
  assert.equal((await api(note('é'.repeat(limits.characters)), 'accents')).status, 204)
  assert.equal(saved.length, 3)
})

test('one network runs out alone, and many together stop at the shared limit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 })
  let saved = 0
  const api = feedbackApi(async () => void saved++)
  const send = async (network) => (await api(note('Note ' + saved), network)).status
  for (let i = 0; i < limits.network.burst; i++) assert.equal(await send('one'), 204)
  assert.equal(await send('one'), 429)
  for (let i = saved; i < limits.everyone.burst; i++) assert.equal(await send('n' + i), 204)
  assert.equal(await send('new'), 429)
  assert.equal(saved, limits.everyone.burst)
  t.mock.timers.tick(limits.everyone.everyMs)
  assert.equal(await send('later'), 204)
})

test('a failed save says so without details', async () => {
  const api = feedbackApi(async () => {
    throw Error('secret')
  })
  const response = await api(note('Hello'), 'a')
  assert.equal(response.status, 503)
  assert.equal(await response.text(), '')
})

test('the server takes feedback only from its own pages and known networks', async (t) => {
  const networks = []
  const feedback = async (_, network) => {
    networks.push(network)
    return new Response(null, { status: 204 })
  }
  const app = { fetch: () => new Response('<head></head>') }
  async function serve(env, options) {
    const server = createAppServer(app, env, { feedback, ...options })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const origin = 'http://127.0.0.1:' + server.address().port
    const send = async (from = origin, method = 'POST') =>
      (await fetch(origin + '/api/feedback', { method, headers: { origin: from } })).status
    const page = await (await fetch(origin + '/app')).text()
    return { send, offered: page.includes('wyklo-feedback') }
  }
  const open = await serve({ rooms: assert.fail }, { network: 'local' })
  assert.ok(open.offered)
  assert.equal(await open.send(), 204)
  assert.equal(await open.send('https://elsewhere.invalid'), 403)
  assert.equal(await open.send(undefined, 'PUT'), 405)
  for (const closed of [
    await serve({ rooms: assert.fail }),
    await serve({ DB: {} }, { network: 'local' }),
    await serve({ rooms: assert.fail }, { network: 'local', feedback: undefined }),
  ]) {
    assert.ok(!closed.offered)
    assert.notEqual(await closed.send(), 204)
  }
  assert.deepEqual(networks, ['local'])
})

test('Firestore keeps the same words once', withFirestore, async (t) => {
  const log = t.mock.method(console, 'info', () => {})
  const db = await connect()
  t.after(() => db.terminate())
  const save = feedbackStore(db)
  const id = crypto.randomUUID()
  await save(id, 'First')
  await save(id, 'Second')
  const { message, at } = (await db.collection('feedback').doc(id).get()).data()
  assert.equal(message, 'First')
  assert.ok(Math.abs(at.toMillis() - Date.now()) < 60_000)
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [['New feedback.']],
  )
})
