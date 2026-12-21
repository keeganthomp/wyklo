// FIRESTORE_EMULATOR_HOST=127.0.0.1:8765 node scripts/bench-rooms.mjs [rooms]
// Signed local clients and two app replicas. Excludes HTTP, WebRTC and browser rendering.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID as uuid } from 'node:crypto'
import { Firestore } from '@google-cloud/firestore'
import { paperRooms } from '../server/room-access.ts'
import { firestoreRooms } from '../server/firestore.ts'

const code = () => randomBytes(32).toString('base64url')
const market = { symbol: 'SOL', frame: '15m' }
const query = (revision) => ({ revision, delta: true, replay: true })
const seats = 12

async function open(replicas, hostCode) {
  // Distinct synthetic sources. Room and member quotas stay enabled.
  const secrets = Array.from({ length: seats }, uuid)
  const start = await replicas[0].rooms(
    { op: 'create', hostCode, secret: secrets[0], name: 'Host', ...market },
    secrets[0],
  )
  const { room } = start
  const call = (i, op, data, replica = i % 2) =>
    replicas[replica].rooms({ ...data, room, op, secret: secrets[i] }, secrets[i])
  const join = (i) => call(i, 'join', { name: 'Seat ' + i }, 0)
  const peers = await Promise.all(secrets.map((_, i) => (i ? join(i) : start)))
  const send = (i, op, data, replica) => call(i, op, { ...data, seatToken: peers[i].seatToken }, replica)
  await send(0, 'access', { peer: peers[1].id, allow: true })
  return { send, join, peers, ids: [] }
}

export async function exerciseRooms(count) {
  assert.ok(Number.isInteger(count) && count >= 1 && count <= 40, 'Choose 1 to 40 rooms')
  const port = /^(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(
    process.env.FIRESTORE_EMULATOR_HOST,
  )?.[1]
  assert.ok(port && Number(port) <= 65535, 'Use a disposable loopback Firestore emulator')
  const key = code()
  const hosts = Array.from({ length: count }, code)
  const hashes = hosts.map((host) => createHash('sha256').update(host).digest('base64url'))
  const replicas = [0, 1].map(() =>
    paperRooms(key, hashes, async () => {
      const db = new Firestore({ projectId: 'demo-wyklo-test' })
      return { store: firestoreRooms(db), close: () => db.terminate() }
    }),
  )
  const stats = {}
  async function measure(name, run) {
    const start = performance.now()
    const value = await run()
    const samples = (stats[name] ??= [])
    samples.push(performance.now() - start)
    return value
  }
  try {
    const rooms = await Promise.all(hosts.map((host) => open(replicas, host)))
    // Each wave starts all clients before awaiting any replies.
    const wave = (run) => Promise.all(rooms.flatMap((r) => r.peers.map((_, i) => run(r, i))))
    let revision = 1
    for (let round = 0; round < 2; round++) {
      await wave(async (room, i) => {
        const uid = uuid()
        room.ids.push(uid)
        const data = { uid, ...query(revision) }
        if (i < 2) {
          const line = { kind: 'horizontal', points: [[10 + round, 80 + i]] }
          await measure('draw', () => room.send(i, 'add', { ...data, symbol: 'SOL', line }))
        } else await measure('chat', () => room.send(i, 'chat', { ...data, text: 'Hello ' + i }))
      })
      await wave(async (room, i) => {
        const cursor = { symbol: 'SOL', p: [100 + round, 50 + i] }
        const result = await measure('catchup', () =>
          room.send(i, 'sync', { ...query(revision), cursor }),
        )
        assert.equal(result.revision, revision + seats)
        assert.equal(result.deltas.length, seats)
        assert.deepEqual(new Set(result.deltas.map((d) => d.item.uid)), new Set(room.ids.slice(-seats)))
      })
      revision += seats
      await wave(async (room, i) => {
        const result = await measure('sync', () => room.send(i, 'sync', query(revision)))
        assert.equal(result.board, null)
        assert.equal(result.people.length, seats)
        assert.ok(result.people.every((p) => JSON.parse(p.cursor).p[0] === 100 + round))
      })
    }
    await Promise.all(
      rooms.map(async (room) => {
        const rejoined = await measure('rejoin', () => room.join(1))
        assert.equal(rejoined.id, room.peers[1].id)
        assert.equal(rejoined.people.length, seats)
        room.peers[1] = rejoined
        const restored = await room.send(1, 'sync', query(1))
        assert.equal(restored.revision, revision)
        const items = [...restored.board.messages, ...restored.board.lines]
        assert.equal(items.length, room.ids.length)
        assert.deepEqual(new Set(items.map((item) => item.uid)), new Set(room.ids))
        assert.deepEqual(restored.board, rejoined.board)
        await room.send(0, 'end')
      }),
    )
    return stats
  } finally {
    await Promise.all(replicas.map((instance) => instance.close()))
  }
}

if (import.meta.main) {
  const count = Number(process.argv[2] ?? 20)
  const stats = await exerciseRooms(count)
  console.log(count + ' rooms · ' + count * seats + ' seats · 2 local replicas · Firestore emulator')
  for (const [op, values] of Object.entries(stats)) {
    values.sort((a, b) => a - b)
    const at = (p) => values[Math.ceil(p * values.length) - 1].toFixed(1)
    console.log(op + ' · ' + values.length + ' calls · ms p50 ' + at(0.5) + ' p95 ' + at(0.95))
  }
}
