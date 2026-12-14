import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'

// Exercise the actual join form, room lifecycle and ticket notices without a browser.
function roomPage(t, invite, sessions) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = new URL('https://example.test/room/SOL/15m' + invite)
  const nodes = new Map()
  function get(id) {
    if (nodes.has(id)) return nodes.get(id)
    const node = Object.assign(new EventTarget(), {
      isConnected: true,
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      querySelector: (selector) => get(selector === 'input' ? 'nickname' : 'button/' + id),
      showModal() {
        this.open = true
        nodes.delete('button/enterRoom')
      },
      close() {
        this.open = false
        this.dispatchEvent(new Event('close'))
      },
      blur() {},
      getAnimations: () => [],
      setAttribute() {},
      removeAttribute() {},
      append() {},
      remove() {},
      getContext: () => ({}),
    })
    nodes.set(id, node)
    return node
  }
  const globals = {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), {
      getElementById: get,
      createElement: get,
      body: get('body'),
      querySelector: () => null,
    }),
    location,
    history: { replaceState: (_, __, path) => (location.href = new URL(path, location).href) },
    matchMedia: () => ({ matches: true }),
    cancelAnimationFrame() {},
    sessionStorage: {
      getItem: (k) => sessions.get(k),
      setItem: (k, v) => sessions.set(k, v),
      removeItem: (k) => sessions.delete(k),
    },
  }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k]
  })
  return { get, location }
}

test('retries keep the same room identity and only expired links clear it', async (t) => {
  const room = crypto.randomUUID(),
    key = 'room:' + room,
    secret = crypto.randomUUID()
  const sessions = new Map([[key, secret]])
  const invite = '#room=' + room
  const { get, location } = roomPage(t, invite, sessions)
  const requests = []
  const board = { symbol: 'SOL', frame: '15m', lines: [], messages: [] }
  const statuses = [500, 429, 200, 403, 200, 410, 410]
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(JSON.parse(body))
    const status = statuses.shift()
    if (status === 200) return Response.json({ host: 'A', id: 'A', revision: 1, board })
    return new Response('Room ended', { status })
  })
  const { open } = await import('../src/ui/share.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    el: get('plot'),
    setRoom(value) {
      this.room = value
    },
    updateDrawings() {},
  }
  const context = { chart, select() {}, tools() {} }
  const submit = () => get('enterRoom').onsubmit({ preventDefault() {} })
  const sync = () => {
    t.mock.timers.tick(0)
    return setImmediate()
  }

  await open(context)
  await submit()
  await submit()
  assert.equal(chart.room.owner, true)
  get('tradePanel').open = true
  get('orderError').textContent = 'Minimum amount'
  await sync()
  assert.equal(chart.room, null)
  assert.equal(sessions.get(key), secret)
  assert.equal(location.hash, invite)
  assert.equal(get('orderError').textContent, 'Minimum amount')

  get('tradePanel').open = false
  await open(context)
  await sync()
  assert.deepEqual(
    requests.map((p) => p.op),
    ['join', 'join', 'join', 'sync', 'join', 'sync'],
  )
  assert.ok(requests.every((p) => p.secret === secret))
  assert.equal(sessions.has(key), false)
  assert.equal(location.hash, '')
  assert.equal(location.pathname, '/app')

  // A first-time visitor to the same expired room must not get a retry loop.
  location.hash = invite
  await open(context)
  await submit()
  assert.equal(get('dialog').open, false)
  assert.equal(get('toast').textContent, 'Room ended')
  assert.equal(location.hash, '')
})
