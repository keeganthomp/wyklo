import assert from 'node:assert/strict'
import { test } from 'node:test'
import { noise, strand, strands } from '../src/home/strands.ts'

test('strands resolve into one line and settle on scroll or near the pointer', () => {
  assert.ok(noise(0) > noise(0.3) && noise(0.3) > noise(0.6))
  assert.equal(noise(0.7), 0)
  assert.equal(noise(1), 0)
  assert.ok(noise(0.1, { calm: 1 }) < noise(0.1) * 0.2)
  assert.ok(noise(0.3, { focus: { x: 0.3, strength: 1 } }) < noise(0.3) * 0.4)
})

test('the drawing is deterministic and stays finite at any size', () => {
  assert.equal(strand(3, 0.2, 5), strand(3, 0.2, 5))
  for (const [w, h] of [
    [320, 300],
    [3840, 1200],
  ]) {
    const draw = () => {
      const values = []
      const point = (x, y) => values.push(x, y)
      strands(
        {
          beginPath() {},
          stroke() {},
          moveTo: point,
          lineTo: point,
          createLinearGradient: () => ({ addColorStop() {} }),
        },
        w,
        h,
      )
      return values
    }
    const values = draw()
    assert.ok(values.length && values.every(Number.isFinite))
    assert.deepEqual(draw(), values)
  }
})
