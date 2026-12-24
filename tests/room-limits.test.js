import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { displayName } from '../server/room-rules.ts'
import { roomBudget } from '../server/room-spending.ts'
import { roomSize, roomSpending, roomText, roomTime } from '../src/shared/limits.ts'

const throttled = (error) => error instanceof Response && error.status === 429
const { networkPerDay, serverPerDay, keptForOpenRooms, perRead } = roomSpending
const reads = (dollars) => dollars / perRead

test('a guest cannot pass as the host, copy a name or hide characters in one', () => {
  for (const name of ['Host', ' hOsT ', 'Ho\u200bst', 'Ｈｏｓｔ', 'You', '\u202eHost', '·Host·'])
    assert.equal(displayName(name), 'Guest')
  assert.equal(displayName('Host', [], true), 'Host')
  assert.equal(displayName('Casey · Host', ['Casey']), 'Casey Host')
  assert.equal(displayName('casey', ['Casey', 'Casey 2']), 'casey 3')
  assert.equal(displayName('\u200b\u200b', ['Guest']), 'Guest 2')
  assert.equal(displayName('Zoë 李'), 'Zoë 李')
  assert.equal(displayName('a' + '\u0336'.repeat(20)).length, 3)
  const long = 'x'.repeat(roomText.name)
  assert.equal(displayName(long, [long]).length, roomText.name)
  // One character can normalize into many.
  assert.ok(displayName('ﷺ'.repeat(roomText.name)).length <= roomText.name)
  for (const bad of ['', '  ', 7, undefined, 'x'.repeat(roomText.name + 1)])
    assert.throws(() => displayName(bad), Response)
})

test('one network runs out long before the server does, and earns its share back', (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const budget = roomBudget()
  budget.charge('a', reads(networkPerDay) * 1.01, 0)
  assert.throws(() => budget.check('a'), throttled)
  budget.check('b')
  budget.check('b', true)
  now += 86_400_000 * 0.02
  budget.check('a')
})

test('rooms stop at the daily ceiling however many networks ask, and open rooms last longest', (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const log = t.mock.method(console, 'error', () => {})
  const budget = roomBudget()
  const spend = (dollars) => {
    for (let i = 0; i < 100; i++) budget.charge('network ' + i, reads(dollars / 100), 0)
  }
  spend(serverPerDay * (1 - keptForOpenRooms / 2))
  assert.throws(() => budget.check('new', true), throttled)
  budget.check('new')
  spend(serverPerDay * keptForOpenRooms)
  assert.throws(() => budget.check('new'), throttled)
  assert.equal(log.mock.callCount(), 1)
  now += 86_400_000 / 4
  budget.check('new', true)
})

test('the homepage states the real room limits', async () => {
  const page = await readFile(new URL('../src/home/index.html', import.meta.url), 'utf8')
  assert.ok(page.includes(`up to ${roomSize.people} people for ${roomTime.hours} hours`))
})
