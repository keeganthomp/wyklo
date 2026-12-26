import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followKeyboard, keyboardFit } from '../src/ui/keyboard.ts'

// A panel and its field, with just enough of a page for the keyboard to act on.
function phone(t, { touch = true } = {}) {
  const listeners = {}
  const listen = (name, run) => (listeners[name] = run)
  const classes = new Set()
  const styles = {}
  const moves = []
  const panel = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    style: {
      setProperty: (name, value) => (styles[name] = value),
      removeProperty: (name) => delete styles[name],
    },
    contains: (el) => el === field,
    // It rests at 500 and types at 8. A slide in progress shows at 300.
    getBoundingClientRect: () => ({
      top: moves.at(-1)?.running ? 300 : classes.has('typing') ? 8 : 500,
    }),
    animate(frames, options) {
      const { promise, resolve, reject } = Promise.withResolvers()
      const move = { frames, options, running: true, finished: promise }
      move.land = () => ((move.running = false), resolve())
      move.cancel = () => ((move.running = false), reject(Error('canceled')))
      moves.push(move)
      return move
    },
  }
  const field = {
    value: 'gm',
    selectionStart: 1,
    selectionEnd: 1,
    selected: [],
    closest: (selector) => (selector.includes('input') ? field : panel),
    setSelectionRange: (...range) => field.selected.push(range),
    focus(options) {
      field.options = options
      page.activeElement = field
    },
  }
  const page = {
    documentElement: { clientHeight: 734 },
    activeElement: null,
    querySelectorAll: () => [panel],
    addEventListener: listen,
  }
  const viewport = { height: 734, offsetTop: 0, addEventListener: listen }
  const globals = {
    window: { visualViewport: viewport },
    document: page,
    matchMedia: (query) => ({ matches: query.includes('coarse') && touch }),
  }
  for (const [name, value] of Object.entries(globals)) {
    globalThis[name] = value
    t.after(() => delete globalThis[name])
  }
  followKeyboard()
  return { listeners, classes, styles, moves, field, page, viewport }
}
test('a panel rises by what the keyboard covers, however far iOS has panned', () => {
  // Measured on an iPhone 17 Pro in Safari and in an in-app browser.
  assert.deepEqual(keyboardFit(714, 377, 0), { visible: 377, pan: 0, covered: 337 })
  assert.deepEqual(keyboardFit(714, 377, 337), { visible: 377, pan: 337, covered: 0 })
  assert.deepEqual(keyboardFit(734, 365, 369), { visible: 365, pan: 369, covered: 0 })
  assert.equal(keyboardFit(734, 365, 400).covered, 0)
  assert.equal(keyboardFit(734, 734, 0), undefined)
  assert.equal(keyboardFit(734, 660, 0), undefined, 'browser bars are not a keyboard')
})

test('typing stays on when iOS shrinks innerHeight with the keyboard', (t) => {
  const { listeners, classes, styles, page, field, viewport } = phone(t)
  page.activeElement = field
  viewport.height = globalThis.innerHeight = 365
  t.after(() => delete globalThis.innerHeight)
  listeners.resize()
  assert.ok(classes.has('typing'))
  assert.equal(styles['--covered'], '369px')
  viewport.height = 734
  listeners.resize()
  assert.ok(!classes.has('typing'))
})

test('the caret hides while the panel slides and is drawn again where it lands', async (t) => {
  const { listeners, classes, styles, moves, page, field, viewport } = phone(t)
  page.activeElement = field
  viewport.height = 365
  listeners.resize()
  assert.equal(moves[0].frames.translate[0], '0 492px', 'starts from where the panel was')
  assert.equal(moves[0].options.fill, 'backwards', 'never flashes at its new place first')
  assert.ok(classes.has('sliding'))
  assert.deepEqual(field.selected, [])
  listeners.scroll()
  assert.equal(moves.length, 1, 'a repeated event leaves the slide alone')
  moves[0].land()
  await new Promise(setImmediate)
  assert.ok(classes.has('typing') && !classes.has('sliding'))
  assert.ok(!('--slide-in' in styles))
  assert.deepEqual(field.selected, [[1, 1]])
})

test('closing the keyboard mid-slide turns back from there and never leaves the caret hidden', async (t) => {
  const { listeners, classes, moves, page, field, viewport } = phone(t)
  page.activeElement = field
  viewport.height = 365
  listeners.resize()
  page.activeElement = null
  viewport.height = 734
  listeners.focusout()
  assert.equal(moves[1].frames.translate[0], '0 -200px')
  await new Promise(setImmediate)
  assert.ok(classes.has('sliding'), 'the canceled slide does not end the new one')
  moves[1].land()
  await new Promise(setImmediate)
  assert.equal(classes.size, 0)
  assert.deepEqual(field.selected, [])
})

test('a first tap focuses the field without scrolling, and later taps stay native', (t) => {
  const { listeners, field } = phone(t)
  let prevented = 0
  const tap = { target: field, preventDefault: () => prevented++ }
  listeners.mousedown(tap)
  assert.deepEqual(field.options, { preventScroll: true })
  assert.deepEqual(field.selected, [[2, 2]])
  listeners.mousedown(tap)
  assert.equal(prevented, 1)
})

test('a mouse keeps its own focus and caret placement', (t) => {
  const { listeners, field } = phone(t, { touch: false })
  listeners.mousedown({ target: field, preventDefault: () => assert.fail('left alone') })
  assert.equal(field.options, undefined)
})
