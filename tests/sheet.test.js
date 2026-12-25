import assert from 'node:assert/strict'
import { test } from 'node:test'

const header = { closest: (selector) => selector === '.sectionhead' }
const pointer = (y, time, target = header, pointerId = 1) => ({
  clientX: 20,
  clientY: y,
  timeStamp: time,
  target,
  pointerId,
  isPrimary: pointerId === 1,
  button: 0,
  preventDefault() {
    this.defaultPrevented = true
  },
})

// Exercise the actual native dialog handlers and dismissal logic without a clock or network.
function page(t) {
  const nodes = new Map()
  const frames = new Map()
  const media = { matches: true }
  let frame = 0
  const stats = { reads: 0, writes: 0, captures: 0, closes: 0 }
  function get(key) {
    if (nodes.has(key)) return nodes.get(key)
    const node = {
      dataset: {},
      offsetTop: 200,
      offset: 0,
      height: 600,
      style: {
        transition: '',
        value: '',
        setProperty(name, value) {
          this[name] = value
        },
        set transform(value) {
          this.value = value
          if (value) stats.writes++
        },
      },
      closest: () => null,
      querySelector: () => null,
      blur() {},
      showModal() {
        this.open = true
      },
      close() {
        this.open = false
        stats.closes++
      },
      getAnimations: () => [],
      getBoundingClientRect() {
        stats.reads++
        return { top: this.offsetTop + this.offset, height: this.height }
      },
      setPointerCapture(id) {
        assert.equal(this.capture, undefined)
        this.capture = id
        stats.captures++
      },
      hasPointerCapture(id) {
        return this.capture === id
      },
      releasePointerCapture(id) {
        assert.equal(this.capture, id)
        this.capture = undefined
      },
    }
    nodes.set(key, node)
    return node
  }
  const globals = {
    document: Object.assign(new EventTarget(), { getElementById: get, querySelector: () => null }),
    window: new EventTarget(),
    matchMedia: () => media,
    requestAnimationFrame(callback) {
      const id = frame++
      frames.set(id, callback)
      return id
    },
    cancelAnimationFrame(id) {
      frames.delete(id)
    },
  }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k]
  })
  function paint() {
    assert.equal(frames.size, 1)
    const callback = frames.values().next().value
    frames.clear()
    callback()
  }
  return { stats, media, paint, frames }
}

test('mobile sheet gestures', async (t) => {
  const { stats, media, paint, frames } = page(t)
  const {
    tradePanel: ticket,
    watchPanel,
    dialog,
    showPanel,
    modal,
    dismiss,
  } = await import('../src/ui/dialogs.ts')
  function reset(panel) {
    assert.equal(panel.style.value, '')
    assert.equal(panel.style.transition, '')
    assert.equal(panel.capture, undefined)
    assert.equal(frames.size, 0)
  }

  await t.test('release projects velocity, recovers reversals and forgets old motion', () => {
    showPanel(ticket, 'trade')
    ticket.onpointerdown(pointer(0, 0))
    ticket.onpointermove(pointer(80, 40))
    paint()
    assert.equal(ticket.style.value, 'translate3d(0,80px,0)')
    ticket.onpointerup(pointer(80, 200))
    reset(ticket)
    assert.ok(ticket.open, 'a pause erased the initial flick')
    ticket.offset = 38
    ticket.onpointerdown(pointer(0, 0))
    ticket.onpointermove(pointer(254, 160))
    paint()
    assert.equal(ticket.style.value, 'translate3d(0,292px,0)')
    ticket.onpointermove(pointer(190, 175))
    ticket.onpointerup(pointer(190, 180))
    reset(ticket)
    assert.ok(ticket.open, 'an upward reversal recovered the sheet')
    ticket.offset = 0
    ticket.onpointerdown(pointer(0, 0))
    ticket.onpointermove(pointer(80, 40))
    ticket.onpointerup(pointer(80, 45))
    ticket.onpointerup(pointer(80, 45))
    reset(ticket)
    assert.equal(stats.closes, 1)
    assert.ok(!ticket.open)
    // 520 of 600px left at about 1.6px/ms takes longer than the cap, so the cap applies.
    assert.match(
      ticket.style['--coast'],
      /^clamp\(60ms, [\d.]+ms, 0\.867 \* var\(--slide-time\)\) linear$/,
    )
    showPanel(ticket, 'trade')
    dismiss(ticket)
    assert.equal(ticket.style['--coast'], '', 'the close button keeps its own motion')
    showPanel(watchPanel, 'watchlist')
    watchPanel.height = 300
    watchPanel.onpointerdown(pointer(0, 0))
    watchPanel.onpointermove(pointer(100, 300))
    watchPanel.onpointerup(pointer(100, 350))
    assert.ok(!watchPanel.open, 'distance is scaled to the sheet')
    reset(watchPanel)
  })

  await t.test('scrolling, taps, controls and desktop never start drags', async () => {
    showPanel(ticket, 'trade')
    const captured = stats.captures
    for (const target of [{ closest: () => false }, { closest: () => true }]) {
      const down = pointer(0, 0, target)
      ticket.onpointerdown(down)
      assert.ok(!down.defaultPrevented)
      ticket.onpointermove(pointer(400, 100))
      ticket.onpointerup(pointer(400, 110))
    }
    media.matches = false
    ticket.onpointerdown(pointer(10, 0))
    ticket.onpointerup(pointer(500, 100))
    media.matches = true
    assert.equal(stats.captures, captured)
    assert.ok(ticket.open)
    // A prompt over a sheet swipes away on its own.
    modal('Review', '')
    dialog.onpointerdown(pointer(10, 0))
    dialog.onpointerup(pointer(500, 100))
    await dismiss(dialog)
    assert.ok(ticket.open && !dialog.open)
    for (const movement of [
      pointer(4, 10),
      pointer(22, 4),
      pointer(-100, 10),
      { ...pointer(40, 10), clientX: 150 },
    ]) {
      ticket.onpointerdown(pointer(0, 0))
      ticket.onpointermove(movement)
      ticket.onpointerup(movement)
      reset(ticket)
      assert.ok(ticket.open)
    }
  })

  await t.test('interruption cancels pending frames, pointer capture and stale dismissals', async () => {
    const interrupt = [
      () => ticket.onpointercancel(pointer(100, 10)),
      () => ticket.onlostpointercapture(pointer(100, 10, ticket)),
      () => ticket.onpointerdown(pointer(120, 15, header, 2)),
      () => window.dispatchEvent(new Event('resize')),
      () => window.dispatchEvent(new Event('blur')),
      () => modal('Price alert', '', 'alert'),
    ]
    for (const stop of interrupt) {
      ticket.onpointerdown(pointer(0, 0))
      ticket.onpointermove(pointer(200, 10))
      paint()
      ticket.onpointermove(pointer(300, 14))
      stop()
      ticket.onpointerup(pointer(400, 20))
      reset(ticket)
      assert.ok(ticket.open)
    }
    assert.ok(dialog.open)
    dialog.onpointerdown(pointer(0, 0))
    dialog.onpointermove(pointer(300, 10))
    modal('Confirm', '')
    dialog.onpointerup(pointer(400, 20))
    assert.ok(dialog.open && dialog.dataset.sheet === 'menu')
    reset(dialog)
    await dismiss(dialog)
    await dismiss(ticket)
  })

  await t.test('a late slide-out cannot close a replacement prompt', async () => {
    modal('Price alerts', '', 'alert')
    const animation = Promise.withResolvers()
    const previous = dialog.getAnimations
    dialog.getAnimations = () => [{ finished: animation.promise }]
    dialog.onpointerdown(pointer(0, 0))
    dialog.onpointerup(pointer(300, 200))
    assert.ok(dialog.inert && dialog.open)
    modal('Price alerts', '', 'alert')
    assert.ok(dialog.inert, 'refresh keeps the original dismissal')
    modal('Review', '')
    assert.equal(dialog.inert, false)
    animation.reject(new Error('interrupted'))
    await new Promise(setImmediate)
    assert.ok(dialog.open)
    dialog.getAnimations = previous
    await dismiss(dialog)
    assert.ok(!dialog.open)
  })

  await t.test('160,000 moves across 2,000 sheet opens draw once per frame and leave no work', () => {
    const before = { ...stats }
    const sheets = [
      [ticket, 'trade'],
      [watchPanel, 'watchlist'],
      [dialog, 'portfolio'],
      [dialog, 'alert'],
    ]
    for (let cycle = 0; cycle < 2000; cycle++) {
      const [panel, sheet] = sheets[cycle % sheets.length]
      showPanel(panel, sheet)
      panel.onpointerdown(pointer(0, 0))
      for (let i = 1; i <= 80; i++) {
        panel.onpointermove(pointer(3 * i, i))
        if (i % 20 === 0) paint()
      }
      panel.onpointerup(pointer(240, 200))
      reset(panel)
      assert.equal(panel.open, false)
    }
    assert.equal(stats.captures - before.captures, 2000)
    assert.equal(stats.closes - before.closes, 2000)
    assert.equal(stats.reads - before.reads, 2000)
    assert.equal(stats.writes - before.writes, 8000)
  })
})
