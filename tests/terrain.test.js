import assert from 'node:assert/strict'
import { test } from 'node:test'
import { landscape, terrain, terrainMesh } from '../src/home/terrain.ts'

test('the animated landscape uses the same seeded grains as the static canvas', async () => {
  const w = 390,
    h = 281
  const mesh = await terrainMesh(w, h)
  assert.deepEqual(await terrainMesh(w, h), mesh)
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

test('scrolling smooths each row while retaining relief and bounding the point budget', async () => {
  for (const [w, h] of [
    [320, 230],
    [1440, 533],
    [3840, 750],
  ]) {
    const mesh = await terrainMesh(w, h)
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

test('combined and still-only passes paint the same visible grains as the social card', async () => {
  const w = 390
  const h = 282
  const capture = () => ({
    dots: [],
    fillRect(x, y, size) {
      this.dots.push(x, y, size, this.globalAlpha)
    },
  })
  const expected = capture()
  terrain(expected, w, h, h * 0.82)
  const combined = capture()
  const mesh = await terrainMesh(w, h, undefined, combined)
  assert.deepEqual(combined.dots, expected.dots)
  assert.deepEqual(mesh, await terrainMesh(w, h))
  const still = capture()
  assert.equal(await terrainMesh(w, h, undefined, still, false), undefined)
  assert.deepEqual(still.dots, expected.dots)
})

test('large terrain passes yield between rows and drop obsolete work on resize', async (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now++)
  const job = new AbortController()
  let painted = 0
  const pending = terrainMesh(1440, 346, job.signal, {
    fillRect() {
      painted++
    },
  })
  assert.ok(painted > 0 && painted < 5000)
  const firstSlice = painted
  job.abort()
  assert.equal(await pending, undefined)
  assert.equal(painted, firstSlice)
})

test('only the latest canvas size is published and animation gets its mesh once', async (t) => {
  const connection = { saveData: false }
  Object.defineProperty(navigator, 'connection', { value: connection, configurable: true })
  let resize
  globalThis.ResizeObserver = class {
    constructor(callback) {
      resize = (width) => callback([{ contentRect: { width, height: 282 } }])
    }
    observe() {}
  }
  const calls = []
  globalThis.devicePixelRatio = 3
  globalThis.document = {
    createElement: () => ({ getContext: () => ({ scale() {}, fillRect() {} }) }),
  }
  t.after(() => {
    delete globalThis.ResizeObserver
    delete globalThis.devicePixelRatio
    delete globalThis.document
    delete navigator.connection
  })
  const canvas = { getContext: () => ({ drawImage: (back) => calls.push(back.width) }) }
  const take = landscape(canvas, { matches: true })
  resize(900)
  resize(390)
  assert.deepEqual(calls, [])
  const prepared = await take()
  assert.deepEqual(calls, [780])
  assert.equal(canvas.width, 780)
  assert.deepEqual(prepared, { width: 390, height: 282, mesh: await terrainMesh(390, 282) })
  assert.equal(take(), undefined)
  for (const matches of [false, true]) {
    connection.saveData = matches
    const still = landscape(canvas, { matches })
    resize(320)
    assert.equal(await still(), undefined)
  }
  assert.deepEqual(calls, [780, 640, 640])
})
