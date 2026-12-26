import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dollarCents } from '../src/market/assets.ts'
import { quantity, size } from '../src/shared/format.ts'
import { bindDecimal, decimalText, groupDecimal } from '../src/ui/decimal.ts'
import { editDecimal } from '../src/ui/keypad.ts'

test('dollars and targets group without rounding incomplete or precise edits', () => {
  for (const [text, shown] of [
    ['', ''],
    ['.', '0.'],
    ['.05', '0.05'],
    ['001234.', '1,234.'],
    ['10000.00', '10,000.00'],
    ['84567.890', '84,567.890'],
    ['1234567890123.45', '1,234,567,890,123.45'],
    ['0.000012345', '0.000012345'],
  ]) {
    assert.equal(groupDecimal(text), shown)
    assert.equal(groupDecimal(shown), shown)
    assert.equal(decimalText({ value: shown }), shown.replaceAll(',', '').replace(/\.$/, ''))
  }
  const field = new EventTarget()
  bindDecimal(field, () => {})
  field.value = ' $1,234.50 '
  field.oninput()
  assert.equal(field.value, '1,234.50')
  assert.equal(dollarCents(decimalText(field)), 123450n)
  for (field.value of ['1,23', '1,00,000', '1.234,56', '123.4.', '1,000.001', '1e5', '-1,234.56']) {
    field.oninput()
    assert.throws(() => dollarCents(decimalText(field)))
  }
})

test('touch edits preserve cents and never flatten a malformed pasted comma', () => {
  const type = (keys) => [...keys].reduce((v, k) => groupDecimal(editDecimal(v, k)), '')
  assert.equal(type('1234.00'), '1,234.00')
  assert.equal(type('1,25'), '1.25')
  assert.equal(editDecimal('1,000', 'Backspace'), '100')
  assert.equal(editDecimal('1,25', 'Backspace'), '1,2')
  assert.equal(editDecimal('1,000.', '0'), '1000.0')
})

test('quantities show asset precision without padding or scientific notation', () => {
  assert.equal(quantity('BTC', 1234.5 / 80000), '0.01543125 BTC')
  assert.equal(quantity('BTC', 0.00000001), '0.00000001 BTC')
  assert.equal(quantity('BTC', 1e-10), '< 0.00000001 BTC')
  assert.equal(quantity('BTC', 0), '0 BTC')
  // Short sizes round fractions only, never whole units.
  assert.equal(size('SOL', 0.412915372), '0.412915 SOL')
  assert.equal(size('PUMP', 1234567.891234), '1,234,567.8912 PUMP')
  assert.equal(size('BTC', 0.00001234), '0.00001234 BTC')
  assert.equal(quantity('BONK', 12340000), '12,340,000 BONK')
  assert.equal(quantity('SOL', 1040.5), '1,040.5 SOL')
})
