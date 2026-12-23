import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { palette } from '../src/shared/palette.ts'
import { ease } from '../src/shared/motion.ts'

test('canvas and interface share one set of colors and one curve', async () => {
  const css = await readFile('src/shared/base.css', 'utf8')
  for (const [name, color] of Object.entries(palette))
    assert.ok(css.includes(`--${name}: ${color};`), name)
  assert.ok(css.includes(`--ease: ${ease};`))
})
