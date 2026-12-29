import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import test from 'node:test'
import assert from 'node:assert/strict'
import { AlertStore, capacity } from '../src/ui/alert-book.ts'
import { isAlertRule, isAlertSync } from '../src/shared/alert.ts'

const rule = (fields = {}) => ({
  id: crypto.randomUUID(),
  s: 'SOL',
  target: 50,
  above: true,
  waiting: false,
  ...fields,
})
function fixture(t) {
  globalThis.indexedDB = new IDBFactory()
  const storage = new Map()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  })
  t.after(() => {
    delete globalThis.localStorage
    delete globalThis.indexedDB
  })
  return storage
}
test('parallel legacy upgrades keep IDs stable and do not save unrelated sale metadata', async (t) => {
  const db = fixture(t)
  db.set(
    'wyklo:alerts',
    JSON.stringify([
      { s: 'SOL', target: 49, above: false },
      { s: 'SOL', target: 100, above: true, dollars: 90, amount: '1600000000' },
      { s: 'BUG', target: 1, above: true },
      null,
    ]),
  )
  const a = new AlertStore()
  const b = new AlertStore()
  await Promise.all([a.init(), b.init()])
  assert.deepEqual(a.book, b.book)
  assert.equal(a.book.active.length, 2)
  assert.equal(a.book.active[1].amount, '1600000000')
  assert.ok(!db.has('wyklo:alerts') && !('dollars' in a.book.active[1]))
})
test('two stale tabs add independently, fire once, and never resurrect deleted rules', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const b = new AlertStore()
  const x = rule()
  const y = rule({ s: 'JUP' })
  const z = rule({ target: 60 })
  await Promise.all([a.init(), b.init()])
  await Promise.all([a.add(x), b.add(y)])
  await a.reload()
  assert.equal(a.book.active.length, 2)
  await b.add(z)
  const observe = (tab) => tab.observe(new Set([x.id]), 50, 123)
  const hits = await Promise.all([observe(a), observe(b)])
  assert.equal(hits.flat().length, 1)
  assert.deepEqual(
    a.book.active.map((r) => r.id),
    [y.id, z.id],
  )
  await b.remove(y.id)
  await a.remove(z.id)
  const reload = new AlertStore()
  await reload.init()
  assert.equal(reload.book.active.length, 0)
  assert.deepEqual(reload.book.history, [{ rule: x, at: 123, value: 50, remote: false, rearmed: false }])
})
test('an alert is kept once, even from two tabs, and can be set again after it fires', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const b = new AlertStore()
  const x = rule()
  const issues = await Promise.all([a.add(x), b.add(rule())])
  assert.deepEqual(issues.toSorted(), ['', 'You already have this alert.'])
  assert.equal(await a.add(rule({ above: false })), '')
  assert.equal(await a.add(rule({ amount: '1000000000' })), '')
  await a.observe(new Set([a.book.active[0].id]), 51, 123)
  assert.equal(await a.add(rule()), '')
  // Rearming the old one would now make a second.
  const [{ rule: old }] = a.book.history
  assert.ok(await a.add({ ...old, id: crypto.randomUUID(), waiting: true }, old.id))
  assert.equal(a.book.history[0].rearmed, false)
})
test('one alert that no longer makes sense never stops the others', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const x = rule()
  await a.add(x)
  await a.update((b) => {
    b.active.push(rule({ s: 'GONE' }))
    b.history.push({ rule: rule({ s: 'GONE' }), at: 1, value: 1, remote: false, rearmed: false })
    return true
  })
  await a.reload()
  assert.equal(a.error, '')
  assert.deepEqual(a.book.active, [x])
  assert.deepEqual(a.book.history, [])
  assert.equal(await a.add(rule({ s: 'JUP' })), '')
})
test('a hit stays new until someone looks, in every tab, without another upload', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const b = new AlertStore()
  const x = rule()
  await a.add(x)
  await a.observe(new Set([x.id]), 51, 123)
  assert.equal(a.unseen, 1)
  await b.reload()
  assert.equal(b.unseen, 1)
  const { revision } = b.book
  await b.see()
  assert.equal(b.book.revision, revision)
  await a.reload()
  assert.equal(a.unseen, 0)
  // Hits saved before this was kept are not news.
  await a.update((book) => delete book.seen)
  await b.reload()
  assert.equal(b.unseen, 0)
})
test('a late exact-size quote cannot match a replacement, rearm needs a fresh reset first', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const sale = rule({ amount: '1000000000', above: false })
  const seen = (id) => (n) => a.observe(new Set([id]), n, 123)
  await a.add(sale)
  await seen(sale.id)(49)
  const next = { ...sale, id: crypto.randomUUID(), waiting: true }
  assert.equal(await a.add(next, sale.id), '')
  assert.ok(await a.add({ ...next, id: crypto.randomUUID() }, sale.id))
  const sample = seen(next.id)
  for (const n of [49, 50, NaN, Infinity, 0]) assert.deepEqual(await sample(n), [])
  assert.ok(a.book.active[0].waiting)
  await sample(51)
  assert.equal(a.book.active[0].waiting, false)
  assert.deepEqual(await seen(sale.id)(48), [])
  assert.equal((await sample(50)).length, 1)
  assert.equal(a.book.history.length, 2)
})
test('storage failure leaves the active list intact and never claims notification success', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const x = rule()
  await a.add(x)
  t.mock.method(IDBObjectStore.prototype, 'put', () => {
    throw Error()
  })
  assert.deepEqual(await a.observe(new Set([x.id]), 51, 1000), [])
  assert.ok(a.error)
  assert.equal(a.book.active.length, 1)
  assert.ok(await a.add(rule()))
})
test('a server event racing a local observation is retained only once, stale sync cannot wipe newer rules', async (t) => {
  fixture(t)
  const a = new AlertStore()
  const b = new AlertStore()
  const x = rule()
  const y = rule({ s: 'JUP' })
  await a.add(x)
  await a.update((book) => {
    book.push = 'on'
    return true
  })
  const response = {
    revision: a.book.revision,
    expiresAt: 10000,
    checkedAt: 1000,
    ready: [],
    events: [{ id: x.id, at: 950, value: 52 }],
  }
  assert.ok(isAlertSync(response))
  await b.add(y)
  await Promise.all([a.merge(response), b.observe(new Set([x.id]), 51, 1000)])
  await a.merge(response)
  assert.equal(a.book.history.length, 1)
  assert.deepEqual(a.book.active, [y])
  assert.ok(a.book.revision > a.book.synced)
  assert.equal(isAlertSync({ ...response, events: [{ ...response.events[0], value: Infinity }] }), false)
})
test('push bounds apply to distinct sizes, alert validation rejects injected input', () => {
  assert.equal(capacity(Array.from({ length: 25 }, () => rule({ amount: '1' }))), '')
  assert.ok(capacity(Array.from({ length: 26 }, () => rule())))
  assert.ok(capacity(['1', '2', '3', '4'].map((amount) => rule({ amount }))))
  for (const bad of [
    { target: -1 },
    { target: 1.0001 },
    { id: 'junk' },
    { amount: '0' },
    { wallet: 'private' },
    { amount: 3 },
  ])
    assert.equal(isAlertRule(rule(bad)), false)
})

test('an earlier background observation replaces the reopening tick without undoing a rearm', async (t) => {
  fixture(t)
  const store = new AlertStore()
  const original = rule()
  await store.add(original)
  await store.update((book) => {
    book.push = 'on'
    return true
  })
  await store.observe(new Set([original.id]), 54, 3000)
  const again = { ...original, id: crypto.randomUUID(), waiting: true }
  await store.add(again, original.id)
  const receipt = {
    revision: store.book.revision,
    events: [{ id: original.id, value: 51, at: 2000 }],
    ready: [],
    expiresAt: 10000,
    checkedAt: 2000,
  }
  await store.merge(receipt)
  assert.equal(await store.merge(receipt), false)
  await store.reload()
  assert.deepEqual(store.book.active, [again])
  assert.deepEqual(store.book.history, [
    { rule: original, value: 51, at: 2000, remote: true, rearmed: true },
  ])
})

test('the newest 100 hits survive reload and the oldest drop out', async (t) => {
  fixture(t)
  const store = new AlertStore()
  const rules = Array.from({ length: 101 }, () => rule())
  await store.update((book) => {
    book.active = rules
    return true
  })
  await store.observe(new Set([rules[0].id]), 53, 100)
  await store.observe(new Set(rules.map((r) => r.id)), 60, 103)
  const reloaded = new AlertStore()
  await reloaded.init()
  assert.equal(reloaded.book.history.length, 100)
  assert.ok(reloaded.book.history.every((h) => h.value === 60 && h.at === 103))
  assert.deepEqual(reloaded.book.active, [])
})

test('a line moves only its own alert, never another at the same price', async (t) => {
  fixture(t)
  const store = new AlertStore()
  await store.init()
  const mine = rule({ target: 60 })
  await store.add(mine)
  // Dragging a line that has no alert touches nothing.
  assert.equal(await store.setLine('line', rule({ target: 70 }), true), '')
  assert.deepEqual(store.book.active, [mine])
  // There is already one here, so the line can't add a second. It can bring its own.
  const [first, moved] = [rule({ target: 65 }), rule({ target: 60 })]
  assert.match(await store.setLine('line', rule({ target: 60 })), /already/)
  assert.deepEqual(store.book.active, [mine])
  assert.equal(await store.setLine('line', first), '')
  assert.equal(store.ofLine('line').id, first.id)
  assert.equal(await store.setLine('line', moved, true), '')
  assert.deepEqual(store.book.active, [mine, moved])
  // Each line keeps its own.
  const other = rule({ target: 70 })
  assert.equal(await store.setLine('other', other), '')
  await store.remove(moved.id)
  assert.equal(store.ofLine('line'), undefined)
  assert.equal(store.ofLine('other').id, other.id)
  // An alert that fired can't come back when its line moves.
  assert.equal(await store.setLine('line', rule({ target: 80 }), true), '')
  assert.deepEqual(store.book.active, [mine, other])
  // The binding survives a reload.
  const reopened = new AlertStore()
  await reopened.init()
  assert.equal(reopened.ofLine('other').id, other.id)
})
