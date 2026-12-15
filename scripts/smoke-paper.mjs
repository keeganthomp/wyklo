// node scripts/smoke-paper.mjs SERVICE_ORIGIN [SECOND_REVISION_ORIGIN]
// Keep the optional Cloud Run identity token in WYKLO_ID_TOKEN, never argv.
import assert from 'node:assert/strict'

const token = process.env.WYKLO_ID_TOKEN
const uuid = () => crypto.randomUUID()
class Failure extends Error {}

function target(raw) {
  const url = new URL(raw)
  assert.ok(raw === url.origin || raw === url.origin + '/')
  if (url.protocol === 'http:' && !token && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    return { origin: url.origin, service: 'local' }
  assert.equal(url.protocol, 'https:')
  assert.ok(!url.port && /^[a-z0-9][a-z0-9.-]*\.run\.app$/.test(url.hostname))
  // A traffic tag changes only the prefix of a Cloud Run hostname.
  return { origin: url.origin, service: url.hostname.replace(/^[a-z0-9-]+---/, '') }
}

async function request(origin, path, status = 200, data) {
  const label = data?.op ? 'Room ' + data.op : path.endsWith('.js') ? 'Script' : path
  const headers = token ? { Authorization: 'Bearer ' + token } : {}
  if (data) Object.assign(headers, { 'Content-Type': 'application/json', Origin: origin })
  const response = await fetch(origin + path, {
    headers,
    method: data ? 'POST' : 'GET',
    body: JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  }).catch(() => {
    throw new Failure(label + ' request failed')
  })
  if (response.status !== status)
    throw new Failure(label + ' expected HTTP ' + status + ', got ' + response.status)
  return response
}

async function checkSite(origin) {
  if (token) {
    for (const path of ['/app', '/api/room', '/api/trade']) {
      const anonymous = await fetch(origin + path, {
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
        ...(path === '/app'
          ? {}
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Origin: origin },
              body: '{}',
            }),
      })
      await anonymous.body?.cancel()
      if (anonymous.status !== 403) throw new Failure('Anonymous access check failed for ' + path)
    }
  }
  for (const path of ['/', '/app']) {
    const response = await request(origin, path)
    assert.match(response.headers.get('content-type'), /^text\/html/)
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const html = await response.text()
    if (path === '/') assert.ok(html.includes('href="/app"'))
    else {
      assert.ok(html.includes('<meta name="wyklo-paper-only" content="true">'))
      assert.ok(html.includes('id="workspace"') && html.includes('id="share"'))
    }
    // Never forward the token to an arbitrary URL from the response.
    const src = html.match(/<script type="module" src="(\/(?:app|home)-[A-Z0-9]{8}\.js)"/)?.[1]
    assert.ok(src?.startsWith(path === '/' ? '/home-' : '/app-'))
    const js = await request(origin, src)
    assert.match(js.headers.get('content-type'), /javascript/)
    assert.ok((await js.text()).length > 0)
  }
  await (await request(origin, '/api/trade', 403, {})).body?.cancel()
}

async function roomCall(origin, data, status = 200) {
  const response = await request(origin, '/api/room', status, data)
  if (status !== 200) return response.body?.cancel()
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.match(response.headers.get('content-type'), /^application\/json/)
  return response.json()
}

async function checkRooms(first, second) {
  const secret = uuid()
  const market = { symbol: 'SOL', frame: '15m' }
  const created = await roomCall(first, { op: 'create', secret, name: 'Host', ...market })
  const { room, host } = created
  assert.match(room, /^[a-f0-9-]{36}$/)
  const client =
    (origin, key) =>
    (op, data = {}, status) =>
      roomCall(origin, { ...data, op, secret: key, room }, status)
  const admin = client(first, secret)
  const guest = client(second, uuid())
  try {
    assert.equal(created.id, host)
    assert.equal(created.revision, 1)
    assert.deepEqual(created.board, { ...market, lines: [], messages: [] })
    const joined = await guest('join', { name: 'Guest' })
    const peer = joined.id
    assert.equal(joined.host, host)
    assert.notEqual(peer, host)
    assert.equal(joined.people.find((p) => p.id === peer)?.draw, 0)
    const stroke = { symbol: 'SOL', uid: uuid(), line: { kind: 'horizontal', points: [[10, 20]] } }
    await guest('add', stroke, 403)
    await guest('access', { peer, allow: true, id: host }, 403)
    await client(second, uuid())('sync', { id: host }, 403)
    await admin('access', { peer, allow: true })
    await guest('add', stroke)
    const message = { uid: uuid(), text: 'Release check' }
    await guest('chat', message)
    const { board, revision } = await admin('sync')
    assert.equal(revision, 3)
    assert.deepEqual(board.lines, [{ ...stroke.line, uid: stroke.uid, symbol: 'SOL', id: peer }])
    assert.equal(board.messages.length, 1)
    assert.equal(board.messages[0].id, peer)
    assert.equal(board.messages[0].uid, message.uid)
    assert.equal(board.messages[0].text, message.text)
    await admin('access', { peer, allow: false })
    await guest('add', { ...stroke, uid: uuid() }, 403)
  } finally {
    assert.equal((await admin('end')).ended, true)
  }
  await guest('sync', {}, 410)
}

let phase = 'configuration'
try {
  assert.ok(process.argv.length === 3 || process.argv.length === 4)
  const first = target(process.argv[2])
  const second = process.argv[3] === undefined ? first : target(process.argv[3])
  assert.equal(first.service, second.service)
  if (second !== first) assert.notEqual(first.origin, second.origin)
  phase = 'Paper site'
  await checkSite(first.origin)
  if (second !== first) await checkSite(second.origin)
  phase = 'room lifecycle'
  await checkRooms(first.origin, second.origin)
  console.log('Paper smoke passed for ' + (second === first ? 'one endpoint' : 'two revision endpoints'))
} catch (error) {
  // Fetch errors, assertion diffs and response bodies can contain credentials or room details.
  console.error(
    'Paper smoke failed during ' + phase + (error instanceof Failure ? '. ' + error.message : ''),
  )
  process.exitCode = 1
}
