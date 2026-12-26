import { test } from 'node:test'
import assert from 'node:assert/strict'
import { links } from '../src/rooms/links.ts'
import { playback } from '../src/rooms/playback.ts'

const relay = { server: { urls: 'turn:relay.test' }, lifeMs: 3_600_000 }
function connect(t, me = 'host', protocol = 'wyklo.motion.1') {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const channels = []
  const configs = []
  const connections = []
  class Connection {
    constructor(config) {
      configs.push(config)
      connections.push(this)
    }
    connectionState = 'connected'
    localDescription = { sdp: 'test' }
    close() {}
    setLocalDescription() {
      this.onicecandidate({ candidate: { candidate: 'relay' } })
    }
    setRemoteDescription() {
      this.ondatachannel({ channel: this.createDataChannel() })
    }
    createDataChannel(_, options) {
      const channel = {
        protocol: options?.protocol ?? protocol,
        readyState: 'open',
        bufferedAmount: 0,
        sent: [],
        send(data) {
          this.sent.push(JSON.parse(data))
        },
        push(message) {
          this.onmessage({ data: JSON.stringify(message) })
        },
      }
      channels.push(channel)
      return channel
    }
  }
  globalThis.window = globalThis
  globalThis.document = Object.assign(new EventTarget(), { hidden: false })
  globalThis.RTCPeerConnection = Connection
  const received = []
  const views = []
  const typing = []
  const wake = t.mock.fn()
  const news = []
  const direct = links(
    'host',
    me,
    async () => ({}),
    (id, cursor) => {
      received.push([id, cursor])
      return cursor
    },
    wake,
    (view) => views.push(view),
    (id) => typing.push(id),
    (beacon) => news.push(beacon),
  )
  t.after(() => {
    direct.close()
    delete globalThis.window
    delete globalThis.document
    delete globalThis.RTCPeerConnection
  })
  const people = [
    { id: 'host' },
    ...Array.from({ length: 11 }, (_, i) => ({ id: String(i), offer: 'sdp' })),
  ]
  direct.sync(people, 0, relay)
  return { configs, connections, channels, received, direct, people, views, wake, typing, news }
}
const sample = (seq, from = 'spoof') => ({ from, seq, cursor: { symbol: 'SOL', p: [seq, 1] } })

test('host coalesces 11 guest streams, binds sender IDs and drops superseded motion', (t) => {
  const { channels, received, direct } = connect(t)
  for (const channel of channels) {
    channel.push(sample(1))
    channel.push(sample(3))
    channel.push(sample(2))
  }
  assert.equal(received.length, 22)
  t.mock.timers.tick(8)
  for (const channel of channels) {
    assert.equal(channel.sent.length, 1)
    assert.deepEqual(
      channel.sent[0].map((p) => p[0]),
      channels.map((_, i) => String(i)),
    )
    assert.ok(channel.sent[0].every((p) => p[3][0] === 3))
  }
  channels[0].push(sample(4))
  channels[0].push({ seq: 5, cursor: null })
  assert.equal(channels[1].sent[1].cursor, null)
  direct.close()
  t.mock.timers.tick(9)
  assert.equal(channels[1].sent.length, 2)
})
test('a dropped link hands motion to the server until it returns or is replaced', (t) => {
  const { connections, direct, wake, people } = connect(t, 'me', 'wyklo.motion.2')
  const [link] = connections
  const change = (state) => {
    link.connectionState = state
    link.onconnectionstatechange()
  }
  assert.ok(direct.has('host'))
  change('disconnected')
  assert.equal(direct.has('host'), false)
  assert.equal(wake.mock.callCount(), 1)
  change('connected')
  assert.ok(direct.has('host'))
  change('failed')
  direct.sync([...people, { id: 'me' }])
  assert.equal(connections.length, 1)
  const later = Date.now() + 20_001
  t.mock.method(Date, 'now', () => later)
  direct.sync([...people, { id: 'me' }])
  assert.equal(connections.length, 2)
  assert.ok(direct.has('host'))
})
test('only the host can tell guests what is new', (t) => {
  const beacon = { revision: 4, people: 'host1' }
  const host = connect(t, 'host', 'wyklo.motion.2')
  host.direct.beacon(beacon)
  assert.ok(host.channels.every(({ sent }) => sent.at(-1).news.revision === 4))
  host.channels[0].push({ news: beacon })
  assert.deepEqual(host.news, [])
})
test('guests hear the host’s news', (t) => {
  const { channels, news } = connect(t, '0')
  channels[0].push({ news: { revision: 4, people: 'host1' } })
  assert.deepEqual(news, [{ revision: 4, people: 'host1' }])
})
// A hand moving one unit each millisecond. Each sample is [arrival, sent], by two unrelated clocks.
function replay(arrivals, until) {
  const track = playback()
  const frames = []
  const queue = arrivals.toSorted((a, b) => a[0] - b[0])
  for (let now = queue[0][0]; now < until; now += 16) {
    while (queue.length && queue[0][0] <= now) {
      const [at, x] = queue.shift()
      track.push([x, 0], at, x + 5e6)
    }
    const { p, moving } = track.at(now)
    frames.push({ now, x: p[0], moving })
  }
  return { track, frames }
}
test('a cursor keeps an even pace through jitter and lost samples, then rests where it was left', () => {
  const jitter = [0, 9, 2, 12, 5, 14, 1, 7]
  const arrivals = Array.from({ length: 200 }, (_, i) => [1040 + i * 16 + jitter[i % 8], i * 16])
  const { frames } = replay(
    arrivals.filter((_, i) => i % 23 !== 7),
    4600,
  )
  const middle = frames.filter(({ now }) => now > 1700 && now < 4100)
  const steps = middle.slice(1).map(({ x }, i) => x - middle[i].x)
  assert.ok(Math.min(...steps) > 11 && Math.max(...steps) < 18, steps.map(Math.round).join())
  // Close behind the hand, on a connection that takes 40 to 54 ms.
  assert.ok(middle.every(({ now, x }) => now - 1000 - x < 110))
  assert.equal(frames.at(-1).x, 199 * 16)
  assert.equal(frames.at(-1).moving, false)
})
test('a cursor leaves a rest promptly and survives a restarted clock', () => {
  const { track, frames } = replay(
    [
      [1000, 0],
      [3000, 2000],
    ],
    3200,
  )
  assert.ok(frames.every(({ now, x }) => now >= 3000 || x === 0))
  assert.equal(frames.at(-1).x, 2000)
  track.push([7, 7], 3300, 12)
  assert.deepEqual(track.at(3316), { p: [7, 7], moving: false })
})
test('guests skip echoes and stale motion independently per author', (t) => {
  const {
    channels: [host],
    received,
  } = connect(t, '0')
  const pack = (...items) => items.map(({ from, seq, cursor }) => [from, seq, cursor.symbol, cursor.p])
  host.push(pack(sample(4, '0'), sample(7, '1'), sample(6, '2')))
  host.push(pack(sample(2, '1'), sample(9, '2')))
  assert.deepEqual(
    received.map(([id, c]) => [id, c.p[0]]),
    [
      ['1', 7],
      ['2', 6],
      ['2', 9],
    ],
  )
})

test('incompatible clients receive individual cursor updates, and strokes skip batching', (t) => {
  const { channels } = connect(t)
  channels[1].protocol = ''
  channels[0].push(sample(1))
  channels[1].push(sample(1))
  const line = {
    kind: 'trend',
    points: [
      [1, 1],
      [2, 2],
    ],
  }
  channels[0].push({ ...sample(2), cursor: { ...sample(2).cursor, line } })
  assert.deepEqual(channels[2].sent[0].cursor.line, line)
  channels[3].push(sample(3))
  t.mock.timers.tick(8)
  assert.deepEqual(
    channels[2].sent.map((p) => p.from),
    ['0', '1', '3'],
  )
})

test('one noisy peer cannot force repeated syncs or crowd out other guests', (t) => {
  const { channels, received } = connect(t)
  const noisy = channels[0]
  const quiet = channels[1]
  for (let i = 1; i <= 1000; i++) noisy.push({ refresh: true })
  assert.equal(quiet.sent.length, 1)
  quiet.push(sample(1))
  assert.equal(received.length, 1)
  t.mock.timers.tick(200)
  assert.equal(quiet.sent.length, 2)
})

const view = { symbol: 'SOL', frame: '15m', bounds: [1_800_000_000, 1_800_090_000] }
test('only the host can broadcast a viewport and only v2 peers receive it', (t) => {
  const { channels, received, direct, people, views } = connect(t, 'host', 'wyklo.motion.2')
  const [first, legacy, busy] = channels
  legacy.protocol = 'wyklo.motion.1'
  busy.bufferedAmount = 65536
  first.push({ view, seq: 1 })
  first.push({ bridge: true, seq: 2 })
  assert.deepEqual([received, views], [[], []])
  direct.view(view)
  assert.deepEqual(first.sent, [{ view, seq: 1 }])
  assert.deepEqual([legacy.sent, busy.sent], [[], []])
  // Repair a dropped update on a subsequent sync without changing its sequence.
  busy.bufferedAmount = 0
  busy.onopen()
  direct.sync(people)
  assert.deepEqual(busy.sent, [{ view, seq: 1 }])
  assert.equal(legacy.sent.length, 0)
})

test('stale, malformed or duplicate viewports never move the guest chart', (t) => {
  const {
    channels: [host],
    views,
    direct,
  } = connect(t, '0')
  direct.view(view)
  assert.deepEqual(host.sent, [])
  host.push({ view, seq: 2 })
  host.push({ view, seq: 2 })
  host.push({ view, seq: 1 })
  host.push({ view: { ...view, bounds: [9, 3] }, seq: 4 })
  host.push({ view: { ...view, frame: 'bogus' }, seq: 5 })
  host.push({ view, seq: 1.5 })
  const next = { ...view, symbol: 'ETH' }
  host.push({ view: next, seq: 3 })
  assert.deepEqual(views, [view, next])
})

test('viewport repair goes quiet when idle and resumes for late arrivals', (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const { channels, direct, people } = connect(t, 'host', 'wyklo.motion.2')
  direct.view(view)
  for (let i = 0; i < 12; i++) {
    now += 900
    direct.sync(people)
  }
  assert.equal(channels[0].sent.length, 4)
  channels[0].onopen()
  direct.sync(people)
  assert.deepEqual(channels[0].sent[4], { view, seq: 1 })
})

test('a v2 guest keeps HTTP fallback and sends only compatible messages to an old host', (t) => {
  const {
    channels: [host],
    direct,
    received,
  } = connect(t, '0')
  host.push(sample(1, 'host'))
  direct.send({ from: '0', cursor: sample(2).cursor })
  direct.view(view)
  direct.relay('1', sample(3).cursor)
  direct.send({ refresh: true })
  assert.equal(received.length, 1)
  assert.equal(direct.bridged(), false)
  assert.deepEqual(host.sent, [{ from: '0', cursor: sample(2).cursor, seq: 1 }, { refresh: true }])
})

test('a mixed host forwards server-only motion to direct guests until hidden', (t) => {
  const { channels, direct, people } = connect(t, 'host', 'wyklo.motion.2')
  const [first, legacy, unlinked] = channels
  legacy.protocol = 'wyklo.motion.1'
  unlinked.readyState = 'closed'
  first.onopen()
  direct.sync(people)
  const { cursor } = sample(3)
  direct.relay('2', cursor)
  direct.relay('1', cursor) // Already direct, do not echo the HTTP copy.
  assert.deepEqual(first.sent, [
    { bridge: true, seq: 1 },
    { from: '2', cursor, seq: 2, relayed: true },
  ])
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  direct.relay('2', null)
  assert.equal(first.sent.length, 3)
  assert.equal(first.sent[2].bridge, false)
  assert.deepEqual([legacy.sent, unlinked.sent], [[], []])
})

test('a slow host hands relay polling back to guests until the connection recovers', (t) => {
  const { channels, direct, people } = connect(t, 'host', 'wyklo.motion.2')
  const [first, unlinked] = channels
  unlinked.readyState = 'closed'
  first.onopen()
  direct.sync(people, 40)
  direct.sync(people, 160)
  direct.sync(people, 120)
  direct.relay('1', sample(1).cursor)
  direct.sync(people, 60)
  assert.deepEqual(
    first.sent.map((m) => m.bridge),
    [true, false, true],
  )
})

test('a slow guest ignores the longer route and still receives direct motion', (t) => {
  const {
    channels: [host],
    direct,
    people,
    received,
  } = connect(t, '0')
  host.push({ bridge: true, seq: 1 })
  host.push({ ...sample(2, '1'), relayed: true })
  direct.sync(people, 160)
  assert.equal(direct.bridged(), false)
  host.push({ ...sample(3, '1'), relayed: true })
  host.push(sample(4, 'host'))
  direct.sync(people, 120)
  assert.equal(direct.bridged(), false)
  direct.sync(people, 60)
  assert.ok(direct.bridged())
  assert.deepEqual(
    received.map(([id, c]) => [id, c.p[0]]),
    [
      ['1', 2],
      ['host', 4],
    ],
  )
})

test('guests revert to the HTTP relay on a hidden, suspended or disconnected host', (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const {
    channels: [host],
    direct,
    wake,
  } = connect(t, '0')
  assert.equal(direct.bridged(), false)
  host.push({ bridge: true, seq: 1 })
  assert.ok(direct.bridged())
  host.push({ bridge: false, seq: 2 })
  host.push({ bridge: true, seq: 1 })
  assert.equal(direct.bridged(), false)
  assert.equal(wake.mock.callCount(), 1)
  host.push({ bridge: true, seq: 3 })
  now += 1601
  assert.equal(direct.bridged(), false)
  host.push({ bridge: true, seq: 4 })
  assert.ok(direct.bridged())
  host.readyState = 'closed'
  assert.equal(direct.bridged(), false)
})

test('typing hints name the real sender, reach the others and carry no text', (t) => {
  const { channels, typing } = connect(t, 'host', 'wyklo.motion.2')
  channels[3].push({ typing: 'someone-else', text: 'private' })
  assert.deepEqual(typing, ['3'])
  const heard = channels.map((c) => c.sent.filter((m) => 'typing' in m))
  assert.deepEqual(heard[3], [])
  assert.deepEqual(heard[0], [{ typing: '3' }])
})
test('a guest never sees its own typing echoed', (t) => {
  const { channels, typing } = connect(t, '0', 'wyklo.motion.2')
  channels[0].push({ typing: '0' })
  channels[0].push({ typing: '4' })
  assert.deepEqual(typing, ['4'])
})

test('rooms connect only through the relay, and renew a pass before it ends', (t) => {
  const { configs, channels, direct, people } = connect(t, '0')
  assert.deepEqual(configs, [{ iceServers: [relay.server], iceTransportPolicy: 'relay' }])
  assert.equal(direct.needsRelay(), false)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  now += relay.lifeMs
  direct.sync(people)
  assert.equal(direct.has('host'), false)
  assert.equal(direct.needsRelay(), true)
  assert.equal(direct.needsRelay(), false, 'one request at a time')
  direct.sync(people, 0, null)
  assert.equal(channels.length, 1, 'never connects without a relay')
  now += 20_000
  assert.equal(direct.needsRelay(), true)
  direct.sync(people, 0, relay)
  assert.equal(channels.length, 2)
})
