import { test } from 'node:test'
import assert from 'node:assert/strict'
import { badgeHeight, placeLevels } from '../src/chart/level-labels.ts'

const rows = (...ys) => ys.map((y) => ({ at: 1000 - y, y }))
const place = (ys, live, sides = new Map()) =>
  placeLevels(rows(...ys), 400, live, sides).map((level) => level.y)

test('labels sit on their lines and move only to clear the live price, each other and the edges', () => {
  assert.deepEqual(place([50, 120, 300], 200), [50, 120, 300])
  assert.deepEqual(place([], 200), [])
  assert.deepEqual(place([195, 205], 200), [178, 222])
  assert.deepEqual(place([100, 104], 200), [100, 122])
  assert.deepEqual(place([2, 398], undefined), [12, 388])
  assert.deepEqual(place([390, 398], 200), [366, 388])
  const live = 200
  const ys = Array.from({ length: 60 }, (_, i) => 5 + i * 6.5)
  const placed = [...place(ys, live), live].sort((a, b) => a - b)
  for (let i = 1; i < placed.length; i++) assert.ok(placed[i] - placed[i - 1] >= badgeHeight)
  assert.ok(placed[0] >= 12 && placed.at(-1) <= 388)
})

test('a label holds its side while the live price trades around it', () => {
  const sides = new Map()
  assert.deepEqual(place([200], 230, sides), [200])
  for (const live of [205, 199, 201, 185])
    assert.deepEqual(place([200], live, sides), [live - badgeHeight])
  assert.deepEqual(place([200], 170, sides), [200])
  assert.deepEqual(place([200], 195, sides), [217])
  place([], 195, sides)
  assert.equal(sides.size, 0)
})
