// Rooms against a disposable emulator. Never opens a real database or an operator's project.
import assert from 'node:assert/strict'

const emulator = process.env.FIRESTORE_EMULATOR_HOST
export const withFirestore = { skip: !emulator }
export async function connect(projectId = 'demo-wyklo-test') {
  const port = /^(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})$/.exec(emulator)?.[1]
  assert.ok(port && Number(port) <= 65535, 'Use a disposable loopback Firestore emulator')
  const { Firestore } = await import('@google-cloud/firestore')
  return new Firestore({ projectId })
}

const market = { symbol: 'SOL', frame: '15m' }
// Rooms are random, so test files can share one emulator.
export async function rooms(t) {
  const { firestoreRooms } = await import('../server/rooms/store.ts')
  const db = await connect()
  t.after(() => db.terminate())
  const handle = firestoreRooms(db)
  const client =
    (room, secret = crypto.randomUUID()) =>
    (op, data) =>
      handle({ name: 'Guest', ...data, op, room, secret }, '')
  async function create({ host = crypto.randomUUID(), ...data } = {}) {
    const secret = crypto.randomUUID()
    const start = await handle({ op: 'create', name: 'Host', ...market, ...data, secret }, host)
    return { ...start, secret, host: client(start.room, secret), hostId: start.host }
  }
  // A room with a host and one guest.
  async function pair() {
    const { room, host, hostId, secret } = await create()
    const guest = client(room)
    const { id } = await guest('join')
    return { room, secret, host, hostId, guest, id }
  }
  return { db, client, create, pair }
}
