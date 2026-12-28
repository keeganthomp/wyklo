import { test } from 'node:test'
import assert from 'node:assert/strict'
import { relay, relayedRooms } from '../server/rooms/relay.ts'
import { relayedOnly } from '../server/rooms/rules.ts'
import { roomRelay } from '../src/shared/limits.ts'

const key = JSON.stringify({
  account: 'a'.repeat(32),
  id: 'b'.repeat(32),
  secret: 'c'.repeat(64),
  usage: 'd'.repeat(40),
})

function cloudflare(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  t.mock.method(console, 'error', () => {})
  const state = { bytes: 0, down: false, checks: 0, passes: 0, revoked: [] }
  const issue = relay(key, async (url, { body, headers }) => {
    if (url.endsWith('/graphql')) {
      assert.equal(headers.authorization, 'Bearer ' + 'd'.repeat(40))
      state.checks++
      if (state.down) return new Response(null, { status: 500 })
      const groups = state.bytes ? [{ sum: { egressBytes: state.bytes } }] : []
      return Response.json({
        data: { viewer: { accounts: [{ callsTurnUsageAdaptiveGroups: groups }] } },
      })
    }
    assert.equal(headers.authorization, 'Bearer ' + 'c'.repeat(64))
    if (url.endsWith('/revoke')) {
      state.revoked.push(url.split('/').at(-2))
      return new Response(null, { status: 204 })
    }
    assert.equal(JSON.parse(body).ttl, roomRelay.lifeMs / 1000)
    return Response.json({
      iceServers: [
        { urls: ['stun:stun.cloudflare.com:3478'] },
        {
          urls: [
            'turn:turn.cloudflare.com:3478?transport=udp',
            'turn:turn.cloudflare.com:3478?transport=tcp',
            'turns:turn.cloudflare.com:443?transport=tcp',
          ],
          username: 'user' + ++state.passes,
          credential: 'pass',
        },
      ],
    })
  })
  const settle = () => new Promise(setImmediate)
  return { state, issue, settle }
}

test('a pass holds relay routes only, never the key or an address finder', async (t) => {
  const { issue } = cloudflare(t)
  assert.deepEqual(await issue('1.2.3.4'), {
    server: {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turns:turn.cloudflare.com:443?transport=tcp',
      ],
      username: 'user1',
      credential: 'pass',
    },
    lifeMs: roomRelay.lifeMs,
  })
})

test('passes stop and are revoked once the relay nears its free allowance', async (t) => {
  const { state, issue, settle } = cloudflare(t)
  assert.ok(await issue('a'))
  assert.ok(await issue('b'))
  assert.equal(state.checks, 1)
  state.bytes = roomRelay.gigabytes * 1e9
  t.mock.timers.tick(roomRelay.checkMs)
  await settle()
  assert.deepEqual(state.revoked, ['user1', 'user2'])
  assert.equal(await issue('c'), null)
})

test('unknown usage counts as too much', async (t) => {
  const { state, issue } = cloudflare(t)
  state.down = true
  assert.equal(await issue('a'), null)
  assert.equal(state.passes, 0)
})

test('one network cannot take every pass, and an unknown network gets none', async (t) => {
  const { issue } = cloudflare(t)
  assert.equal(await issue(''), null)
  for (let i = 0; i < roomRelay.network.burst; i++) assert.ok(await issue('a'))
  assert.equal(await issue('a'), null)
  assert.ok(await issue('b'))
})

test('only a poll the store accepted can carry a pass', async () => {
  let asked = 0
  const issue = async () => ({ pass: ++asked })
  const rooms = relayedRooms(async ({ removed }) => {
    if (removed) throw new Response(null, { status: 410 })
    return { revision: 1 }
  }, issue)
  assert.deepEqual(await rooms({ op: 'sync', relay: true }, 'a'), { revision: 1, relay: { pass: 1 } })
  assert.deepEqual(await rooms({ op: 'sync' }, 'a'), { revision: 1 })
  assert.deepEqual(await rooms({ op: 'chat', relay: true }, 'a'), { revision: 1 })
  await assert.rejects(rooms({ op: 'sync', relay: true, removed: true }, 'a'))
  assert.equal(asked, 1)
})

test('connection details keep no visitor address', () => {
  const sdp = [
    'v=0',
    'm=application 56347 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 203.0.113.9',
    'a=candidate:1 1 udp 2113937151 192.168.1.5 56347 typ host generation 0',
    'a=candidate:2 1 udp 1677729535 203.0.113.9 56347 typ srflx raddr 192.168.1.5 rport 56347',
    'a=candidate:3 1 udp 33562623 198.51.100.7 40000 typ relay raddr 203.0.113.9 rport 56347',
    'a=ice-ufrag:e2Kv',
  ].join('\r\n')
  const clean = relayedOnly(sdp)
  assert.doesNotMatch(clean, /203\.0\.113\.9|192\.168/)
  assert.match(clean, /198\.51\.100\.7 40000 typ relay raddr 0\.0\.0\.0 rport 0/)
  assert.match(clean, /a=ice-ufrag:e2Kv/)
  assert.equal(relayedOnly(clean), clean)
})

test('a malformed relay key stops the server from starting', () => {
  assert.throws(() => relay('{}'))
  assert.throws(() => relay('not json'))
})
