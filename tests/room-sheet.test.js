import assert from 'node:assert/strict'
import { test } from 'node:test'
import { snapSize } from '../src/rooms/sheet.ts'

test('the chat grip ignores short drags but follows a deliberate flick in either direction', () => {
  for (const [sign, start, end] of [
    [1, 'peek', 'full'],
    [-1, 'full', 'peek'],
  ]) {
    assert.equal(snapSize('half', sign * 43, 0, 800), 'half')
    assert.equal(snapSize('half', sign * 44, 0, 800), end)
    assert.equal(snapSize(start, sign * 12, 0, 800), start)
    assert.equal(snapSize(start, sign * 12, sign * 0.5, 800), 'half')
    // A noisy velocity estimate alone cannot skip the middle stop.
    assert.equal(snapSize(start, sign * 12, sign * 20, 800), 'half')
  }
})

test('a long drag can cross both stops and never carries chat beyond its bounds', () => {
  for (const [sign, start, end] of [
    [1, 'peek', 'full'],
    [-1, 'full', 'peek'],
  ]) {
    assert.equal(snapSize(start, sign * 300, 0, 800), 'half')
    assert.equal(snapSize(start, sign * 300, 0, 650), end)
    assert.equal(snapSize(start, sign * 400, 0, 800), end)
    assert.equal(snapSize(end, sign * 800, sign, 800), end)
  }
})
