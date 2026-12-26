import { test } from 'node:test'
import assert from 'node:assert/strict'

const origin = 'https://alerts.example'
const handlers = {}
let windows = []
const opened = []
const notices = []
globalThis.self = {
  location: { origin },
  addEventListener: (type, handler) => {
    handlers[type] = handler
  },
  clients: {
    matchAll: async (options) => {
      assert.deepEqual(options, { type: 'window', includeUncontrolled: true })
      return windows
    },
    openWindow: async (url) => opened.push(url),
  },
  registration: { showNotification: async (...args) => notices.push(args) },
}
await import('../src/alert-worker.ts')

function dispatch(type, event) {
  let pending
  handlers[type]({
    ...event,
    waitUntil: (task) => {
      pending = task
    },
  })
  assert.ok(pending instanceof Promise)
  return pending
}

test('worker shows only a validated ticker and target and syncs app tabs without forwarding data', async (t) => {
  const postMessage = t.mock.fn()
  const unrelated = t.mock.fn()
  windows = [
    { url: origin + '/app?frame=15m', postMessage },
    { url: origin + '/chart/SOL/15m', postMessage },
    { url: origin + '/markets/sol', postMessage: unrelated },
    { url: 'https://other.example/app', postMessage: unrelated },
  ]
  const id = crypto.randomUUID()
  const payload = {
    id,
    s: 'SOL',
    sale: true,
    at: Date.now(),
    amount: '123456',
    body: 'private',
    url: 'https://other.example/',
  }
  await dispatch('push', { data: { json: () => payload } })
  assert.deepEqual(notices.at(-1), [
    'Wyklo alert',
    {
      tag: 'wyklo-' + id,
      icon: '/wyklo-192.png',
      body: 'SOL sale reached your target.',
    },
  ])
  assert.equal(unrelated.mock.callCount(), 0)
  assert.deepEqual(
    postMessage.mock.calls.map((c) => c.arguments),
    [['wyklo:alert-sync'], ['wyklo:alert-sync']],
  )
  assert.equal(opened.length, 0)
  await dispatch('push', {
    data: { json: () => ({ id, s: 'SOL', above: true, target: 150, at: payload.at }) },
  })
  assert.equal(notices.at(-1)[1].body, 'SOL rose to $150.000')
  await dispatch('push', { data: { json: () => ({ id, at: payload.at, count: 25 }) } })
  assert.equal(notices.at(-1)[1].body, '25 alerts reached their targets.')
  for (const data of [
    { json: () => ({ id, at: payload.at, count: 26 }) },
    null,
    { json: () => ({ ...payload, s: 'private' }) },
    { json: () => ({ id, s: 'SOL', above: true, target: 'private', at: payload.at }) },
    {
      json: () => {
        throw Error('malformed')
      },
    },
  ]) {
    await dispatch('push', { data })
    assert.deepEqual(notices.at(-1)[1], {
      icon: '/wyklo-192.png',
      body: 'Open Wyklo to check your alerts.',
    })
  }
})

test('notification clicks focus a same-origin app or open the fixed alerts route after tab closure', async (t) => {
  const focus = t.mock.fn()
  const postMessage = t.mock.fn()
  const notification = { close: t.mock.fn(), data: { url: 'https://other.example/app' } }
  windows = [
    { url: 'https://other.example/app', focus, postMessage },
    { url: origin + '/app-extra', focus, postMessage },
    { url: origin + '/app', focus, postMessage },
  ]
  await dispatch('notificationclick', { notification })
  assert.equal(focus.mock.callCount(), 1)
  assert.equal(postMessage.mock.callCount(), 1)
  assert.deepEqual(postMessage.mock.calls[0].arguments, ['wyklo:alert-click'])
  assert.equal(opened.length, 0)
  focus.mock.mockImplementationOnce(async () => {
    throw Error('tab closed')
  })
  await dispatch('notificationclick', { notification })
  windows = []
  await dispatch('notificationclick', { notification })
  assert.deepEqual(opened, ['/app?alerts=1', '/app?alerts=1'])
  assert.equal(notification.close.mock.callCount(), 3)
})
