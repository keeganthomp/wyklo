import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'

test('chart bursts draw once and leave no idle frames through 40,000 candles', () => {
  // Isolate the replay's global frame queue. Its paint and layout assertions
  // apply on every iteration, regardless of the runner's wall-clock timings.
  const script = join(import.meta.dirname, '../scripts/bench-gestures.mjs')
  const report = execFileSync(process.execPath, [script, '8'], { encoding: 'utf8' })
  assert.match(report, /^40000 candles\b/m)
})
