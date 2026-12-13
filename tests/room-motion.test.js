import { test } from 'node:test'
import assert from 'node:assert/strict'
import { links } from '../src/rooms/links.ts'

function connect(t, me = 'host') {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const channels = []
  class Connection {
    iceGatheringState = 'complete'
    localDescription = { sdp: 'test' }
    close() {}
    setLocalDescription() {}
    setRemoteDescription() {
      this.ondatachannel({ channel: this.createDataChannel() })
    }
    createDataChannel() {
      const channel = {
        protocol: 'wyklo.motion.1',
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
  globalThis.document = { hidden: false }
  globalThis.RTCPeerConnection = Connection
  const received = []
  const direct = links(
    'host',
    me,
    async () => ({}),
    (id, cursor) => {
      received.push([id, cursor])
      return cursor
    },
    () => {},
  )
  t.after(() => {
    direct.close()
    delete globalThis.window
    delete globalThis.document
    delete globalThis.RTCPeerConnection
  })
  direct.sync([
    { id: 'host' },
    ...Array.from({ length: 11 }, (_, i) => ({ id: String(i), offer: 'sdp' })),
  ])
  return { channels, received, direct }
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
  const noisy = channels[0],
    quiet = channels[1]
  for (let i = 1; i <= 1000; i++) noisy.push({ refresh: true })
  assert.equal(quiet.sent.length, 1)
  quiet.push(sample(1))
  assert.equal(received.length, 1)
  t.mock.timers.tick(200)
  assert.equal(quiet.sent.length, 2)
})
