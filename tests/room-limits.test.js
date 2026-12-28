import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { checkSpace, displayName, message, stroke } from '../server/rooms/rules.ts'
import { roomBudget } from '../server/rooms/spending.ts'
import { roomDrawings, roomSize, roomSpending, roomText, roomTime } from '../src/shared/limits.ts'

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

test('text on the chart cannot hide characters or stack marks, and chat keeps its lines', () => {
  const text = (value) => stroke({ kind: 'text', points: [[1, 2]], text: value }).text
  assert.equal(text(' Buy\u202e here '), 'Buy here')
  assert.equal(text('a' + '\u0336'.repeat(60)).length, 3)
  for (const bad of ['\u200b', '', 7]) assert.throws(() => text(bad), Response)
  assert.equal(message(' one\ntwo 👩‍🚀\u0000 '), 'one\ntwo 👩‍🚀')
  for (const bad of ['\u0001', undefined, 'x'.repeat(roomText.message + 1)])
    assert.throws(() => message(bad), Response)
})

test('guests share less room than the host has, and each has a part of it', () => {
  const lines = (id, n) =>
    Array.from({ length: n }, () => ({ id, kind: 'horizontal', points: [[1, 2]] }))
  const { person, guests, room } = roomDrawings
  const refused = (error) => error instanceof Response && error.status === 409
  checkSpace(lines('a', person.count), 'a', 'host')
  assert.throws(() => checkSpace(lines('a', person.count + 1), 'a', 'host'), refused)
  const crowd = [...lines('a', person.count), ...lines('b', guests.count - person.count)]
  checkSpace(crowd, 'b', 'host')
  assert.throws(() => checkSpace([...crowd, ...lines('c', 1)], 'c', 'host'), refused)
  const rest = room.count - guests.count
  checkSpace([...crowd, ...lines('host', rest)], 'host', 'host')
  assert.throws(() => checkSpace([...crowd, ...lines('host', rest + 1)], 'host', 'host'), refused)
})

test('a room full of drawings still holds the longest chat anyone could send', () => {
  const worst = '"'.repeat(roomText.message)
  assert.equal(message(worst), worst)
  const id = 'a'.repeat(32)
  const uid = crypto.randomUUID()
  const line = { id, name: '"'.repeat(roomText.name), text: worst, at: Date.now(), uid }
  const chat = JSON.stringify(Array(roomSize.messages).fill(line)).length
  assert.ok(chat + roomDrawings.room.bytes + 1000 < roomSize.boardBytes)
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
