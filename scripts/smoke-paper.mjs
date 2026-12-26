// node scripts/smoke-paper.mjs SERVICE_ORIGIN [SECOND_REVISION_ORIGIN]
// Set LIVE_TRADING=true for a service that takes real orders. The check never sends one.
// Use WYKLO_EDGE_KEY for a deployed service, and WYKLO_ID_TOKEN if it is private. Never pass credentials in argv.
import assert from 'node:assert/strict'

const token = process.env.WYKLO_ID_TOKEN
const edgeKey = process.env.WYKLO_EDGE_KEY
const live = process.env.LIVE_TRADING === 'true'
const credential = /^[A-Za-z0-9_-]{43}$/
const uuid = () => crypto.randomUUID()
const market = { symbol: 'SOL', frame: '15m' }
const create = () => ({ op: 'create', secret: uuid(), name: 'Host', ...market })
const alter = (text) => (text[0] === 'A' ? 'B' : 'A') + text.slice(1)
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

async function request(origin, path, status = 200, data, anonymous = false) {
  const label = data?.op ? 'Room ' + data.op : path.endsWith('.js') ? 'Script' : path
  const headers = token && !anonymous ? { Authorization: 'Bearer ' + token } : {}
  // With the key, the check can name its own network as Cloudflare does.
  if (edgeKey) Object.assign(headers, { 'x-wyklo-edge': edgeKey, 'cf-connecting-ip': '192.0.2.1' })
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
  if (![status].flat().includes(response.status))
    throw new Failure(label + ' expected HTTP ' + status + ', got ' + response.status)
  return response
}

async function checkSite(origin) {
  const guarded = [
    // A server that takes orders turns down an empty one. Any other refuses them all.
    ['/api/trade', {}, live ? 400 : 403],
    ['/api/room', { op: 'join', room: uuid(), secret: uuid(), name: 'Guest' }, 403],
  ]
  // Before publication Cloud Run itself rejects anonymous calls. Also check the
  // application guard behind IAM so an unsigned room call cannot pass staging.
  if (token) {
    await (await request(origin, '/app', [200, 403], undefined, true)).body?.cancel()
    for (const [path, body, status] of guarded)
      await (await request(origin, path, [403, status], body, true)).body?.cancel()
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
      assert.equal(html.includes('<meta name="wyklo-paper-only" content="true">'), !live)
      assert.ok(html.includes('<meta name="wyklo-locked-rooms" content="true">'))
      assert.ok(html.includes('id="workspace"') && html.includes('id="share"'))
    }
    // Never forward the token to an arbitrary URL from the response.
    const src = html.match(/<script type="module" src="(\/(?:app|home)-[A-Z0-9]{8}\.js)"/)?.[1]
    assert.ok(src?.startsWith(path === '/' ? '/home-' : '/app-'))
    const js = await request(origin, src)
    assert.match(js.headers.get('content-type'), /javascript/)
    assert.ok((await js.text()).length > 0)
  }
  for (const [path, body, status] of guarded)
    await (await request(origin, path, status, body)).body?.cancel()
  const { bars } = await (await request(origin, '/api/candles/SOL/15m')).json()
  assert.ok(bars.length > 80)
  const prices = await request(origin, '/api/prices')
  let received = ''
  for await (const chunk of prices.body.pipeThrough(new TextDecoderStream())) {
    received += chunk
    if (/data: .*"SOL":\d/.test(received)) break
  }
  assert.match(received, /"SOL":\d/)
}

async function roomCall(origin, data, status = 200) {
  const response = await request(origin, '/api/room', status, data)
  if (status !== 200) return response.body?.cancel()
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.match(response.headers.get('content-type'), /^application\/json/)
  return response.json()
}

async function checkRooms(first, second) {
  const creation = create()
  const created = await roomCall(first, creation)
  const { room, host } = created
  const client =
    (origin, secret, seatToken) =>
    (op, data = {}, status) =>
      roomCall(origin, { ...data, op, secret, room, seatToken }, status)
  const admin = client(first, creation.secret, created.seatToken)
  let guest
  try {
    assert.match(room, /^[a-f0-9-]{36}\.\d{13}\.[A-Za-z0-9_-]{43}$/)
    assert.match(created.seatToken, credential)
    const [id, expiry, signature] = room.split('.')
    assert.ok(Math.abs(Number(expiry) - Date.now() - 86400000) < 60000)
    assert.notEqual(created.seatToken, signature)
    assert.equal(created.id, host)
    assert.equal(created.revision, 1)
    assert.deepEqual(created.board, { ...market, lines: [], messages: [] })
    const join = { op: 'join', name: 'Guest', secret: uuid(), room }
    await roomCall(second, { ...join, room: id }, 403)
    await roomCall(second, { ...join, room: [id, expiry, alter(signature)].join('.') }, 403)
    const joined = await roomCall(second, join)
    assert.match(joined.seatToken, credential)
    assert.notEqual(joined.seatToken, created.seatToken)
    assert.notEqual(joined.seatToken, signature)
    assert.ok(!JSON.stringify(joined).includes(created.seatToken))
    guest = client(second, join.secret, joined.seatToken)
    const peer = joined.id
    assert.equal(joined.host, host)
    assert.notEqual(peer, host)
    const stroke = { symbol: 'SOL', uid: uuid(), line: { kind: 'horizontal', points: [[10, 20]] } }
    // The other revision may be older and let guests draw by a different rule, so set it here.
    await admin('access', { peer, allow: false })
    await guest('add', stroke, 403)
    await guest('access', { peer, allow: true, id: host }, 403)
    await client(second, join.secret)('sync', {}, 403)
    await client(second, join.secret, alter(joined.seatToken))('sync', {}, 403)
    await client(second, creation.secret, joined.seatToken)('sync', { id: host }, 403)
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
    const after = await admin('remove', { peer })
    assert.equal(after.locked, true)
    assert.deepEqual(after.board, { ...market, lines: [], messages: [] })
    // The other revision may be older, so ask the one that removed them.
    const gone = client(first, join.secret, joined.seatToken)
    await gone('sync', {}, 410)
    await roomCall(first, { ...join, secret: uuid() }, 403)
  } finally {
    assert.equal((await admin('end')).ended, true)
  }
  await guest('sync', {}, 410)
}

let phase = 'configuration'
try {
  if (edgeKey) assert.match(edgeKey, credential)
  assert.ok(process.argv.length === 3 || process.argv.length === 4)
  const first = target(process.argv[2])
  const second = process.argv[3] === undefined ? first : target(process.argv[3])
  assert.equal(first.service, second.service)
  if (second !== first) assert.notEqual(first.origin, second.origin)
  phase = 'Paper site'
  // While staging, the first origin still serves the previous release, which can lack
  // endpoints this one adds. Rooms must work across both, so host on the new one.
  await checkSite(second.origin)
  phase = 'room lifecycle'
  await checkRooms(second.origin, first.origin)
  console.log('Paper smoke passed for ' + (second === first ? 'one endpoint' : 'two revision endpoints'))
} catch (error) {
  // Fetch errors, assertion diffs and response bodies can contain credentials or room details.
  console.error(
    'Paper smoke failed during ' + phase + (error instanceof Failure ? '. ' + error.message : ''),
  )
  process.exitCode = 1
}
