import assert from 'node:assert/strict'
import { test } from 'node:test'
import { terrain, terrainMesh } from '../src/home/terrain.ts'

test('the animated landscape uses the same seeded grains as the static canvas', () => {
  const w = 390,
    h = 281
  const mesh = terrainMesh(w, h)
  assert.deepEqual(terrainMesh(w, h), mesh)
  let i = 0
  terrain(
    {
      fillRect(x, y, size) {
        assert.equal(mesh[i], Math.fround((x + size / 2) / w))
        assert.equal(mesh[i + 1], Math.fround((y + size / 2) / h))
        assert.equal(mesh[i + 4], Math.fround(size))
        assert.equal(mesh[i + 5], Math.fround(this.globalAlpha))
        i += 6
      },
    },
    w,
    h,
  )
  assert.equal(i, mesh.length)
})

test('scrolling smooths each row while retaining relief and bounding the point budget', () => {
  for (const [w, h] of [
    [320, 230],
    [1440, 533],
    [3840, 750],
  ]) {
    const mesh = terrainMesh(w, h)
    assert.ok(mesh.length > 0 && mesh.length <= 160000 * 6)
    let original = 0,
      settled = 0
    for (let i = 0; i < mesh.length; i += 6) {
      const depth = mesh[i + 2]
      assert.ok(depth >= 0 && depth <= 1)
      assert.ok(mesh[i + 3] >= 0 && mesh[i + 3] <= 1)
      // Compare adjacent heights at equal depth, skipping jumps between rows.
      if (i && depth === mesh[i - 4]) {
        original += Math.abs(mesh[i + 1] - mesh[i - 5])
        settled += Math.abs(mesh[i + 3] - mesh[i - 3])
      }
    }
    assert.ok(settled > 0 && settled < original, `${w}px terrain should settle without going flat`)
  }
})
