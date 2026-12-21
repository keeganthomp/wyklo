import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exerciseRooms } from '../scripts/bench-rooms.mjs'

const emulator = process.env.FIRESTORE_EMULATOR_HOST

test('the room benchmark refuses external databases and unbounded runs', async (t) => {
  t.after(() => {
    if (emulator === undefined) delete process.env.FIRESTORE_EMULATOR_HOST
    else process.env.FIRESTORE_EMULATOR_HOST = emulator
  })
  for (const host of ['', 'example.invalid:8765', '127.0.0.1:0', '127.0.0.1:65536']) {
    process.env.FIRESTORE_EMULATOR_HOST = host
    await assert.rejects(exerciseRooms(1), /loopback/)
  }
  await assert.rejects(exerciseRooms(41), /1 to 40/)
})

test(
  'two full rooms converge across two replicas after concurrent edits and reconnects',
  {
    skip: !emulator,
  },
  async () => {
    // Verify delivery and isolation on CI, never wall-clock timings.
    const result = await exerciseRooms(2)
    assert.equal(result.chat.length, 40)
    assert.equal(result.draw.length, 8)
    assert.equal(result.catchup.length, 48)
    assert.equal(result.sync.length, 48)
    assert.equal(result.rejoin.length, 2)
  },
)
