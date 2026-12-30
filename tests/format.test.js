import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compact, money, percent, profit, profitTone, tone } from '../src/shared/format.ts'

test('a change too small to show never reads as a loss', () => {
  assert.equal(percent(-0.0049), '+0.00%')
  assert.equal(tone(-0.0049), 'positive')
  assert.equal(percent(-0.005), '-0.01%')
  assert.equal(tone(-0.005), 'negative')
  assert.equal(percent(NaN), '—')
  assert.equal(money(-0.004), '$0.00')
  assert.equal(money(-0.004, 3), '-$0.004')
  assert.equal(money(-1234.5), '-$1,234.50')
})

test('profit carries its sign and color, and breaking even has neither', () => {
  assert.deepEqual([profit(12.5), profitTone(12.5)], ['+$12.50', 'positive'])
  assert.deepEqual([profit(-12.5), profitTone(-12.5)], ['-$12.50', 'negative'])
  assert.deepEqual([profit(0.004), profitTone(0.004)], ['$0.00', ''])
  assert.deepEqual([profit(-0.004), profitTone(-0.004)], ['$0.00', ''])
  assert.deepEqual([profit(NaN), profitTone(NaN)], ['—', ''])
})

test('short figures move to the next unit instead of rounding up to 1,000', () => {
  assert.equal(compact(999.99), '999.99')
  assert.equal(compact(999.996), '1.00K')
  assert.equal(compact(999_990), '999.99K')
  assert.equal(compact(999_996), '1.00M')
  assert.equal(compact(999_996_000), '1.00B')
  assert.equal(compact(0), '0.00')
})
