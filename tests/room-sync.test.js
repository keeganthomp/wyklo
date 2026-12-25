import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canBridge, syncDelay } from '../src/rooms/sync.ts'
import { rooms, withFirestore } from './firestore.mjs'

const idle = {
  errors: 0,
  urgent: false,
  hidden: false,
  owner: false,
  relay: true,
  linked: false,
  alone: false,
  connecting: false,
  informed: false,
  active: false,
  sending: false,
  drawing: false,
  elapsed: 40,
}

test('moving guests keep sending, ink has priority and stalled requests never pile up', () => {
  const delay = (overrides) => syncDelay({ ...idle, ...overrides })
  assert.equal(delay({}), 380)
  assert.equal(delay({ linked: true }), 900)
  assert.equal(delay({ linked: true, sending: true }), 70)
  assert.equal(delay({ drawing: true, active: true }), 50)
  assert.equal(delay({ elapsed: 300, active: true }), 16)
  assert.equal(delay({ active: true, hidden: true }), 3500)
  assert.equal(delay({ connecting: true }), 70)
  assert.equal(delay({ urgent: true }), 0)
  assert.equal(delay({ urgent: true, errors: 1 }), 1400)
  assert.equal(delay({ errors: 10 }), 8000)
})

test('quiet rooms ask rarely, unless nobody is there to say what changed', () => {
  const delay = (overrides) => syncDelay({ ...idle, relay: false, ...overrides })
  assert.equal(delay({ informed: true }), 5000)
  assert.equal(delay({}), 1800)
  assert.equal(delay({ owner: true }), 900)
  assert.equal(delay({ owner: true, alone: true }), 450)
  assert.equal(delay({ owner: true, alone: true, hidden: true }), 3500)
})

// Measure the serialized roster for one actual poll, not a guessed
// bytes-per-seat constant. Excludes compression, headers, signaling and edits.
async function responseBytes({ create, client }, n, route) {
  const { room, host } = await create()
  for (let i = 1; i < n; i++) {
    const guest = client(room)
    await guest('join', { name: 'Guest ' + i })
    const linked = route === 'direct' || (route === 'mixed' && i < n - 1)
    const cursor = !linked && i === n - 1 ? { symbol: 'SOL', p: [1800000000, 59.123] } : undefined
    await guest('sync', { revision: 1, linked, cursor })
  }
  const result = await host('sync', { revision: 1 })
  assert.equal(result.people.length, n)
  return Buffer.byteLength(JSON.stringify(result))
}

// Steady state, one moving guest. Mixed means just that guest lacks a direct
// link. Count requests across all seats and sample the displayed cursor's age
// every 16 ms at 20 different poll offsets. HTTP is reliable. Drop every 20th
// data channel packet per hop. No wall-clock sleeps, production or cloud I/O.
function model(n, route, rtt) {
  const direct = route === 'direct'
  const bridge = route === 'mixed' && n > 2 && canBridge(true, rtt)
  const period = (owner, linked) =>
    rtt +
    syncDelay({
      ...idle,
      elapsed: rtt,
      owner,
      linked,
      relay: !direct,
      active: !direct && !linked,
    })
  const perMinute = (p) => Math.ceil(60000 / p)
  const host = period(true, false)
  const sender = period(false, false)
  const requests = perMinute(host) + perMinute(sender) + (n - 2) * perMinute(period(false, bridge))
  const ages = []
  const step = n > 4 ? 33 : 16
  const hop = rtt / 2
  for (let i = 0; i < 20; i++) {
    const offset = ((i + 0.5) * host) / 20
    let position = 0
    let delivered = 0
    for (let t = 0; t < 6000; t += 16) {
      // The host relays another guest's motion to the observer in rooms > 2.
      if (direct) {
        const seq = Math.floor((t - (n === 2 ? hop : rtt) - (n >= 4 ? 8 : 0)) / step)
        if (seq % 20 && (n === 2 || (seq + 9) % 20)) position = seq * step
      } else {
        const poll = Math.floor((t - offset - rtt - (bridge ? hop : 0)) / host)
        if (!bridge || poll % 20) {
          const upload = Math.floor((poll * host + offset) / sender) * sender
          position = Math.floor(upload / step) * step
        }
      }
      if (t > 1000) {
        assert.ok(position >= delivered)
        delivered = position
        ages.push(t - position)
      }
    }
  }
  ages.sort((a, b) => a - b)
  return { requests, p95: ages[Math.ceil(ages.length * 0.95) - 1] }
}

test('room cadence model at 2, 6 and 12 seats with a single active cursor', withFirestore, async (t) => {
  const store = await rooms(t)
  for (const seats of [2, 6, 12]) {
    for (const route of ['direct', 'mixed', 'relay']) {
      const bytes = await responseBytes(store, seats, route)
      for (const rtt of [40, 160]) {
        const { requests, p95 } = model(seats, route, rtt)
        if (route === 'direct' && rtt === 40) assert.ok(p95 < 150)
        if (route === 'mixed' && seats > 2) {
          const relay = model(seats, 'relay', rtt)
          if (rtt === 40) assert.ok(requests < relay.requests * 0.6)
          else assert.deepEqual({ requests, p95 }, relay)
        }
        t.diagnostic(
          `${seats} seats ${route}, RTT ${rtt}ms: ${bytes}B measured reply; ` +
            `modeled p95 cursor age ${p95}ms, ${requests} polls/min, ${requests * bytes}B/min, ` +
            `${requests * (seats + 1)} unbatched header/seat reads/min`,
        )
      }
    }
  }
})
