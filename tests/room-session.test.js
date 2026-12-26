import { test } from 'node:test'
import { defaults } from '../src/chart/options.ts'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'

// A chart nobody has moved or drawn on.
const ordinary = { opts: defaults, bars: [], drawings: [], offset: 0, scale: 1, panY: 0 }

// Exercise the actual join form, room lifecycle and ticket notices without a browser.
function roomPage(t, invite, sessions) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const location = new URL('https://example.test/room/SOL/15m' + invite)
  const nodes = new Map()
  function get(id) {
    if (nodes.has(id)) return nodes.get(id)
    const node = Object.assign(new EventTarget(), {
      isConnected: true,
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      querySelector: (selector) => {
        return get(selector === 'input' ? 'nickname' : 'button/' + id)
      },
      style: { setProperty() {} },
      showModal() {
        this.open = true
        nodes.delete('button/enterRoom')
      },
      close() {
        this.open = false
        this.dispatchEvent(new Event('close'))
      },
      blur() {},
      focus() {},
      select() {},
      getAnimations: () => [],
      setAttribute() {},
      removeAttribute() {},
      append() {},
      remove() {},
      getContext: () => ({}),
    })
    nodes.set(id, node)
    return node
  }
  const globals = {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), {
      getElementById: get,
      createElement: get,
      body: get('body'),
      querySelector: (selector) =>
        selector.includes('wyklo-locked-rooms') ? { content: 'true' } : null,
    }),
    location,
    history: { replaceState: (_, __, path) => (location.href = new URL(path, location).href) },
    matchMedia: () => ({ matches: true }),
    cancelAnimationFrame() {},
    sessionStorage: {
      getItem: (k) => sessions.get(k),
      setItem: (k, v) => sessions.set(k, v),
      removeItem: (k) => sessions.delete(k),
    },
  }
  Object.assign(globalThis, globals)
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k]
  })
  return { get, location }
}

test('retries keep the same room identity and only expired links clear it', async (t) => {
  const room = crypto.randomUUID() + '.' + (Date.now() + 86400000) + '.' + 'x'.repeat(43)
  const seatToken = 's'.repeat(43)
  const key = 'room:' + room
  const secret = crypto.randomUUID()
  const sessions = new Map([[key, secret]])
  const invite = '#room=' + room
  const { get, location } = roomPage(t, invite, sessions)
  const requests = []
  const board = { symbol: 'SOL', frame: '15m', lines: [], messages: [] }
  const statuses = [500, 429, 200, 403, 200, 410, 410]
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(JSON.parse(body))
    const status = statuses.shift()
    if (status === 200) return Response.json({ host: 'A', id: 'A', revision: 1, board, seatToken })
    return new Response('Room ended', { status })
  })
  const { open } = await import('../src/ui/share.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    el: get('plot'),
    setRoom(value) {
      this.room = value
    },
    updateDrawings() {},
  }
  const context = { chart, select() {}, tools() {} }
  const submit = () => get('enterRoom').onsubmit({ preventDefault() {} })
  function sync() {
    t.mock.timers.tick(0)
    return setImmediate()
  }

  await open(context)
  await submit()
  await submit()
  assert.equal(chart.room.owner, true)
  get('tradePanel').open = true
  get('orderError').textContent = 'Minimum amount'
  await sync()
  assert.equal(chart.room, null)
  assert.equal(sessions.get(key), secret)
  assert.equal(location.hash, invite)
  assert.equal(get('orderError').textContent, 'Minimum amount')

  get('tradePanel').open = false
  await open(context)
  await sync()
  assert.deepEqual(
    requests.map((p) => p.op),
    ['join', 'join', 'join', 'sync', 'join', 'sync'],
  )
  assert.ok(requests.every((p) => p.secret === secret))
  assert.equal(sessions.has(key), false)
  assert.equal(location.hash, '')
  assert.equal(location.pathname, '/app')

  // A first-time visitor to the same expired room must not get a retry loop.
  location.hash = invite
  await open(context)
  await submit()
  // It says so, and offers a room of their own.
  assert.equal(get('title').textContent, 'Room closed')
  assert.equal(get('roomNote').textContent, 'Room ended')
  assert.match(get('content').innerHTML, /Start your own room/)
  const { dialog } = await import('../src/ui/dialogs.ts')
  dialog.close()
  assert.equal(location.hash, '')
})

for (const host of [true, false]) {
  test('rooms isolate invite and seat token for a ' + (host ? 'host' : 'guest'), async (t) => {
    const room = crypto.randomUUID() + '.' + (Date.now() + 86400000) + '.' + 'x'.repeat(43)
    const invite = '#room=' + room
    const seatToken = 's'.repeat(43)
    const sessions = new Map()
    const { get, location } = roomPage(t, host ? '' : invite, sessions)
    const requests = []
    const board = { symbol: 'SOL', frame: '15m', lines: [], messages: [] }
    const id = host ? 'A' : 'B'
    const people = [{ id, draw: Number(host), name: 'Tester' }]
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
      assert.equal(url, '/api/room')
      const data = JSON.parse(body)
      requests.push(data)
      if (data.op === 'sync') return Response.json({ revision: 1, people })
      return Response.json({
        id,
        host: 'A',
        revision: 1,
        board,
        people,
        seatToken,
        ...(host ? { room } : {}),
      })
    })
    const { open } = await import('../src/ui/share.ts')
    const chart = {
      sym: 'SOL',
      frame: '15m',
      ...ordinary,
      el: get('plot'),
      setRoom(value) {
        this.room = value
      },
      updateDrawings() {},
    }
    const submit = () => get('enterRoom').onsubmit({ preventDefault() {} })
    await open({ chart, select() {}, tools() {} })
    const form = get('content').innerHTML
    if (host) {
      assert.match(form, /Copy chart link/)
      assert.match(form, /Save chart image/)
      assert.match(form, /Start a room/)
      assert.equal(requests.length, 0)
      await get('copyChart').onclick()
      assert.equal(get('chartURL').value, 'https://example.test/chart/SOL/15m')
      location.search = '?seatToken=' + seatToken
      chart.pinned = [1733263200, 96.9804]
      await open({ chart, select() {}, tools() {} })
      await get('copyChart').onclick()
      assert.equal(
        get('chartURL').value,
        'https://example.test/chart/SOL/15m#chart=SOL:15m:1733263200:96.980',
      )
      assert.equal(requests.length, 0)
      await get('startRoom').onclick()
      // Without a clipboard, the link is shown to copy by hand.
      await setImmediate()
    } else await submit()
    assert.equal(chart.room.owner, host)
    assert.equal(location.hash, invite)
    if (host) {
      assert.equal(get('shareURL').value, location.href)
    }
    t.mock.timers.tick(0)
    await setImmediate()
    const [start, sync] = requests
    assert.equal(start.op, host ? 'create' : 'join')
    assert.equal(start.room, host ? undefined : room)
    assert.equal(start.seatToken, undefined)
    assert.equal(sync.op, 'sync')
    assert.equal(sync.room, room)
    assert.equal(sync.seatToken, seatToken)
    assert.deepEqual([...sessions], [['room:' + room, start.secret]])
  })
}

test('a phone sends a new room straight from its share sheet', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const room = crypto.randomUUID() + '.' + (Date.now() + 86400000) + '.' + 'x'.repeat(43)
  const board = { symbol: 'SOL', frame: '15m', lines: [], messages: [] }
  const people = [{ id: 'A', draw: 1, name: 'Host' }]
  const start = { id: 'A', host: 'A', revision: 1, board, people, seatToken: 's'.repeat(43), room }
  t.mock.method(globalThis, 'fetch', async () => Response.json(start))
  const shared = []
  navigator.share = async (data) => {
    shared.push(data)
    throw new DOMException('Closed', 'AbortError')
  }
  t.after(() => delete navigator.share)
  const chart = {
    sym: 'SOL',
    frame: '15m',
    ...ordinary,
    el: get('plot'),
    setRoom() {},
    updateDrawings() {},
  }
  const { open } = await import('../src/ui/share.ts')
  await open({ chart, select() {}, tools() {} })
  await get('startRoom').onclick()
  const url = 'https://example.test/room/SOL/15m#room=' + room
  assert.deepEqual(shared, [{ url }])
  assert.equal(get('invite').hidden, false)
  await get('sendInvite').onclick()
  assert.equal(shared.length, 2)
  // Closing the sheet is not a failure, so nothing falls back to copying.
  assert.notEqual(get('shareURL').value, url)
})

test('rooms reject unsigned links and clear expired signed invites', async (t) => {
  const uuid = crypto.randomUUID()
  const { get, location } = roomPage(t, '#room=' + uuid, new Map())
  const expired = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('Invite expired', { status: 410 }),
  )
  const { open } = await import('../src/ui/share.ts')
  await open({ chart: {} })
  assert.equal(expired.mock.callCount(), 0)
  assert.equal(location.hash, '')
  assert.match(get('toast').textContent, /Invalid room link/)
  location.hash = '#room=' + uuid + '.' + (Date.now() - 5000) + '.' + 'e'.repeat(43)
  await open({ chart: {} })
  await get('enterRoom').onsubmit({ preventDefault() {} })
  assert.equal(expired.mock.callCount(), 1)
  assert.equal(get('roomNote').textContent, 'Invite expired')
  assert.equal(location.hash, '')
  const { dialog } = await import('../src/ui/dialogs.ts')
  dialog.close()
})

function chatRows(get) {
  const box = get('messages')
  const rows = []
  box.children = rows
  Object.defineProperty(box, 'firstElementChild', { get: () => rows[0] })
  box.append = (node) => box.insertBefore(node, null)
  box.insertBefore = (node, next) => {
    node.remove()
    rows.splice(next ? rows.indexOf(next) : rows.length, 0, node)
    node.remove = () => {
      const index = rows.indexOf(node)
      if (index >= 0) rows.splice(index, 1)
    }
  }
  const create = document.createElement
  document.createElement = (tag) => {
    if (!['p', 'button', 'small', 'span'].includes(tag)) return create(tag)
    const node = get(crypto.randomUUID())
    if (tag === 'p') {
      const classes = new Set()
      node.classList = {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        contains: (name) => classes.has(name),
      }
      node.height = 40
      node.getBoundingClientRect = () => ({ top: node.offsetTop - box.scrollTop })
      Object.defineProperty(node, 'offsetTop', {
        get: () => rows.slice(0, rows.indexOf(node)).reduce((y, row) => y + row.height, 0),
      })
    }
    if (tag === 'span') {
      node.children = []
      node.append = (...children) => node.children.push(...children)
      return node
    }
    node.append = (child, body) => {
      if (body) {
        node.firstElementChild = child
        node.body = body
        node.text = body.textContent
      } else {
        node.retry = child
        child.remove = () => delete node.retry
      }
    }
    return node
  }
  return rows
}

test('chat preserves the visible history on rollover and confirms a send in place', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const rows = chatRows(get)
  const box = get('messages')
  const insert = t.mock.method(box, 'insertBefore')
  const jump = get('newMessages')
  box.scrollTo = ({ top }) => {
    box.scrollTop = top
    box.dispatchEvent(new Event('scroll'))
  }
  box.clientHeight = 300
  box.scrollHeight = 3300
  const input = get('message')
  input.value = ''
  const { attach } = await import('../src/rooms/rooms.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    ...ordinary,
    el: get('plot'),
    setRoom() {},
    updateDrawings() {},
  }
  const guest = (uid) => ({ uid: String(uid), id: 'guest', name: 'Guest', text: String(uid) })
  const messages = Array.from({ length: 80 }, (_, i) => guest(i))
  messages[3].id = 'different guest with the same name'
  const board = { symbol: chart.sym, frame: chart.frame, lines: [], messages }
  const people = [{ id: 'me', draw: 1, name: 'Host' }]
  const start = { host: 'me', id: 'me', board, people, revision: 1 }
  const request = async (op, data) => ({
    revision: data.revision + 1,
    people,
    delta: { op: 'chat', item: op === 'chat' ? { ...data, id: 'me' } : guest(79 + data.revision) },
  })
  attach({ chart, select() {}, tools() {} }, { start, key: 'key', secret: 'seat', request })
  const has = (i, name) => rows.at(i).classList.contains(name)
  assert.ok(rows.every((row) => !row.classList.contains('fresh')))
  assert.ok(!has(0, 'continued') && has(1, 'continued'))
  assert.ok(!has(3, 'continued') && !has(4, 'continued'))
  rows[0].height = 78
  // The first survivor gains a sender label as its predecessor falls off.
  Object.defineProperty(rows[1], 'height', { get: () => (rows[0]?.text === '1' ? 75 : 55) })
  const reading = rows[20]
  box.scrollTop = reading.offsetTop + 12
  t.mock.timers.tick(0)
  await setImmediate()
  assert.equal(rows.length, 80)
  assert.equal(rows.at(-1).text, '80')
  assert.ok(!has(-1, 'mine') && has(-1, 'continued') && !has(-1, 'fresh'))
  assert.equal(box.scrollTop, reading.offsetTop + 12)
  assert.equal(jump.hidden, false)
  jump.onclick()
  assert.equal(jump.hidden, true)
  assert.equal(box.scrollTop, box.scrollHeight)

  input.value = 'Local draft'
  input.oninput()
  get('compose').onsubmit({ preventDefault() {} })
  assert.equal(box.scrollTop, box.scrollHeight)
  const draft = rows.at(-1)
  assert.ok(has(-1, 'mine') && has(-1, 'fresh') && has(-1, 'sending'))
  assert.ok(!has(-1, 'continued'))
  const added = t.mock.method(draft.classList, 'add')
  const inserts = insert.mock.callCount()
  box.scrollTop = reading.offsetTop + 12
  await setImmediate()
  assert.equal(rows.length, 80)
  assert.equal(box.scrollTop, reading.offsetTop + 12)
  assert.equal(rows.at(-1), draft)
  assert.equal(insert.mock.callCount(), inserts)
  assert.ok(has(-1, 'mine') && has(-1, 'fresh') && !has(-1, 'sending'))
  assert.ok(!added.mock.calls.some((call) => call.arguments.includes('fresh')))

  box.scrollTop = box.scrollHeight - box.clientHeight - 12
  t.mock.timers.tick(30)
  await setImmediate()
  assert.equal(rows.at(-1).text, '82')
  assert.ok(!has(-1, 'mine') && !has(-1, 'continued') && has(-1, 'fresh'))
  assert.equal(box.scrollTop, box.scrollHeight)
})

test('removing someone takes their messages out of the chat and leaves the rest in place', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const rows = chatRows(get)
  get('message').value = ''
  const { attach } = await import('../src/rooms/rooms.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    ...ordinary,
    el: get('plot'),
    setRoom() {},
    updateDrawings() {},
  }
  const say = (id, text) => ({ uid: text, id, name: id, text })
  const [a, b, c, d] = [say('Sam', 'a'), say('Troll', 'b'), say('Sam', 'c'), say('Troll', 'd')]
  const board = { symbol: 'SOL', frame: '15m', lines: [], messages: [a, b, c, d] }
  const people = [{ id: 'me', draw: 1, name: 'Host' }]
  const start = { host: 'me', id: 'me', board, people, revision: 1 }
  const replies = [
    { ...board, messages: [a, c, say('Sam', 'e')] },
    { ...board, messages: [] },
  ]
  let revision = 1
  const request = async () => ({ revision: ++revision, people, locked: true, board: replies.shift() })
  attach({ chart, select() {}, tools() {} }, { start, key: 'key', secret: 'seat', request })
  const kept = [rows[0], rows[2]]
  t.mock.timers.tick(0)
  await setImmediate()
  assert.deepEqual(
    rows.map((row) => row.text),
    ['a', 'c', 'e'],
  )
  assert.deepEqual(rows.slice(0, 2), kept)
  assert.equal(get('latestText').textContent, 'e')
  t.mock.timers.tick(2000)
  await setImmediate()
  assert.equal(rows.length, 0)
  assert.match(get('messages').innerHTML, /Start the conversation/)
})

test('queued chat failures keep separate retries, recover a dropped reply and preserve a new draft', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const rows = chatRows(get)
  const { attach } = await import('../src/rooms/rooms.ts')
  const board = { symbol: 'SOL', frame: '15m', lines: [], messages: [] }
  const people = [{ id: 'me', draw: 1, name: 'Host' }]
  const start = { host: 'me', id: 'me', board, people, revision: 1 }
  const chart = {
    sym: 'SOL',
    frame: '15m',
    ...ordinary,
    el: get('plot'),
    setRoom() {},
    updateDrawings() {},
  }
  const calls = []
  async function request(op, data) {
    if (op === 'sync') return { people, revision: 1 }
    assert.equal(op, 'chat')
    calls.push(data)
    if (calls.length === 1) throw Error('Lost response')
    if (calls.length === 2) throw Object.assign(Error('Wait'), { status: 429, retry: 1000 })
    const item = { ...data, id: 'me' }
    if (calls.length === 3)
      return {
        revision: 3,
        board: {
          ...board,
          messages: [item, { id: 'other', name: 'Guest', uid: calls[1].uid, text: 'same uid' }],
        },
      }
    return { revision: data.revision + 1, delta: { op: 'chat', item } }
  }
  attach({ chart, select() {}, tools() {} }, { ...start, start, key: 'key', secret: 'seat', request })
  const input = get('message')
  const send = get('button/compose')
  function write(text) {
    input.value = text
    input.oninput()
  }
  const submit = () => get('compose').onsubmit({ preventDefault() {} })
  const labels = () => rows.map((node) => node.text)
  const texts = ['one', 'two', 'three', 'four']
  for (const text of texts) {
    write(text)
    submit()
  }
  write('new draft')
  assert.equal(send.disabled, true)
  await setImmediate()
  assert.deepEqual(labels(), texts)
  assert.equal(calls.length, 2)
  assert.ok(rows.every((row) => row.retry.disabled))
  assert.ok(rows.every((row) => row.classList.contains('failed') && row.classList.contains('mine')))
  t.mock.timers.tick(1000)
  await setImmediate()
  assert.ok(rows.every((row) => !row.retry.disabled))
  assert.equal(send.disabled, false)
  const firstRetry = rows[0].retry
  firstRetry.onclick()
  firstRetry.onclick()
  await setImmediate()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].uid, calls[0].uid)
  assert.equal(calls[2].retryFrom, 1)
  assert.deepEqual(labels(), ['one', 'same uid', 'two', 'three', 'four'])
  assert.equal(rows[0].retry, undefined)
  for (const row of rows.slice(2)) row.retry.onclick()
  await setImmediate()
  assert.equal(calls[3].uid, calls[1].uid)
  assert.equal(calls.length, 6)
  assert.deepEqual(labels(), ['one', 'same uid', 'two', 'three', 'four'])
  assert.ok(rows.every((row, i) => row.classList.contains('mine') === (i !== 1)))
  assert.ok(rows.every((row) => !row.classList.contains('continued')))
  assert.ok(rows.every((row) => !row.classList.contains('failed')))
  assert.ok(rows.every((row) => !row.retry))
  assert.equal(input.value, 'new draft')
  assert.equal(send.disabled, false)
})

test('a rapid pair of room corrections and undos restore the first line without deleting newer work', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const { attach } = await import('../src/rooms/rooms.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    el: get('plot'),
    setRoom(value) {
      this.room = value
    },
    updateDrawings() {},
  }
  const draw = (id, n) => ({
    id,
    uid: crypto.randomUUID(),
    symbol: chart.sym,
    kind: 'horizontal',
    points: [[100, n]],
  })
  const lines = [draw('A', 3), draw('A', 4), draw('B', 5)]
  const board = { symbol: chart.sym, frame: chart.frame, messages: [], lines }
  const requests = []
  let current = lines[0]
  async function request(op, data) {
    requests.push([op, data.rev, data.uid])
    current = data.line
    return { revision: requests.length + 1, board: { ...board, lines: [current, ...lines.slice(1)] } }
  }
  attach(
    { chart, select() {}, tools() {} },
    {
      key: crypto.randomUUID(),
      secret: crypto.randomUUID(),
      name: 'A',
      start: { id: 'A', host: 'A', revision: 1, board },
      request,
    },
  )
  const move = (n) => chart.room.edit('replace', { ...chart.drawings[0], points: [[100, n]] })
  function check(n) {
    assert.deepEqual(chart.drawings[0].points, [[100, n]])
    assert.deepEqual(chart.drawings.slice(1), lines.slice(1))
  }
  move(6)
  check(6)
  move(7)
  check(7)
  chart.room.edit('undo')
  check(6)
  chart.room.edit('undo')
  check(3)
  await setImmediate()
  check(3)
  assert.deepEqual(
    requests,
    [0, 1, 2, 3].map((rev) => ['replace', rev, lines[0].uid]),
  )
  assert.equal(current.rev, 4)
})

test('an overlapping poll replays only missing chat and drawing changes and follows only the host', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const rows = chatRows(get)
  const { attach } = await import('../src/rooms/rooms.ts')
  const { tradePanel } = await import('../src/ui/dialogs.ts')
  const market = { symbol: 'SOL', frame: '15m' }
  const board = { ...market, lines: [], messages: [] }
  const chart = {
    sym: 'SOL',
    frame: '15m',
    el: get('plot'),
    visible: 20,
    get most() {
      return this.bars.length
    },
    points: [],
    bars: Array(100),
    axisTime: { index: (time) => time - 100 },
    events: { custom() {} },
    moveTo(offset, count) {
      Object.assign(this, { offset, count })
    },
    setRoom(room) {
      this.room = room
    },
    updateDrawings() {},
    stopMotion() {},
    render() {},
  }
  const host = { id: 'host', name: 'Casey', draw: 1, seen: 1 }
  const peer = { id: 'peer', name: 'Sam', draw: 1, seen: 1 }
  const people = [host, peer, { id: 'me', name: 'Maya', draw: 0 }]
  const start = { host: host.id, id: 'me', board, people, revision: 1 }
  const pending = Promise.withResolvers()
  let sent
  let polls = 0
  async function request(op, data) {
    assert.ok(data.replay)
    if (op === 'sync') return ++polls === 1 ? pending.promise : { revision: 4, people }
    assert.equal(op, 'chat')
    sent = { op, item: { uid: data.uid, text: data.text, id: 'me', name: 'Maya' } }
    return { revision: 2, delta: sent }
  }
  attach({ chart, select() {}, tools() {} }, { start, key: 'key', secret: 'seat', request })
  t.mock.timers.tick(0)
  const input = get('message')
  input.value = 'Which candle?'
  input.oninput()
  get('compose').onsubmit({ preventDefault() {} })
  await setImmediate()
  assert.equal(rows.length, 1)
  const draft = rows[0]
  const line = { uid: 'line', id: 'host', symbol: 'SOL', kind: 'horizontal', points: [[110, 1]] }
  const viewport = (from, to) => JSON.stringify({ viewport: { ...market, bounds: [from, to] } })
  host.cursor = viewport(120, 149)
  peer.cursor = viewport(150, 189)
  pending.resolve({
    people,
    revision: 4,
    deltas: [
      sent,
      { op: 'add', item: line },
      { op: 'chat', item: { ...host, uid: 'next', text: 'This one' } },
    ],
  })
  await setImmediate()
  assert.deepEqual(
    rows.map((row) => row.text),
    ['Which candle?', 'This one'],
  )
  assert.equal(rows[0], draft)
  assert.deepEqual(chart.drawings, [line])
  assert.equal(chart.count, undefined)
  const button = get('followHost')
  button.onclick()
  assert.deepEqual([chart.count, chart.offset], [30, 50])
  chart.room.detach()
  host.cursor = viewport(155, 189)
  host.seen++
  t.mock.timers.tick(400)
  await setImmediate()
  assert.equal(chart.count, 30)
  tradePanel.open = true
  button.onclick()
  assert.equal(chart.count, 30)
  tradePanel.close()
  assert.deepEqual([chart.count, chart.offset], [35, 10])
  assert.equal(polls, 2)
})

test('attaching a price keeps the note editable, rejects malformed links and sends no invite', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const rows = chatRows(get)
  const { attach } = await import('../src/rooms/rooms.ts')
  const { preview } = await import('../src/rooms/level.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    pinned: [1733263200, 96.9804],
    el: get('plot'),
    setRoom() {},
    updateDrawings() {},
  }
  const people = [{ id: 'me', name: 'Casey', draw: 1 }]
  const board = { symbol: chart.sym, frame: chart.frame, lines: [], messages: [] }
  const start = { host: 'me', id: 'me', board, people, revision: 1 }
  const posted = []
  async function request(op, data) {
    assert.equal(op, 'chat')
    posted.push(data.text)
    return { revision: 1 + posted.length, delta: { op, item: { ...data, id: 'me' } } }
  }
  attach({ chart, select() {}, tools() {} }, { start, key: 'private', secret: 'seat', request })
  const input = get('message')
  input.value = 'Watching this'
  const pin = () => get('roomPin').dispatchEvent(new Event('click'))
  pin()
  const prefix = '#chart=SOL:15m:1733263200:96.980'
  assert.equal(input.maxLength, 499 - prefix.length)
  get('attachment').onclick()
  assert.equal(input.maxLength, 500)
  assert.equal(input.value, 'Watching this')
  pin()
  get('compose').onsubmit({ preventDefault() {} })
  await setImmediate()
  assert.deepEqual(posted, [prefix + '\nWatching this'])
  assert.equal(get('latestAuthor').textContent, 'You')
  assert.equal(get('latestText').textContent, 'SOL · 15m · $96.980 · Watching this')
  assert.equal(rows.length, 1)
  pin()
  assert.equal(get('button/compose').disabled, false)
  get('compose').onsubmit({ preventDefault() {} })
  await setImmediate()
  assert.equal(posted[1], prefix)
  for (const bad of [prefix + '#room=private', '#chart=javascript:alert(1)', prefix + ':extra'])
    assert.equal(preview(bad), bad)
})

test('Draft passes only the shared price, privately, from an active room on the same chart', async (t) => {
  const { get } = roomPage(t, '', new Map())
  const rows = chatRows(get)
  const { attach } = await import('../src/rooms/rooms.ts')
  const { dialog, tradePanel } = await import('../src/ui/dialogs.ts')
  const chart = {
    sym: 'SOL',
    frame: '15m',
    el: get('plot'),
    setRoom(room) {
      this.room = room
    },
    updateDrawings() {},
  }
  const level = '#chart=SOL:15m:1733263200:96.981'
  const note = 'Sell $5,000 in Live'
  const messages = [
    level + '\n' + note,
    level + ':sell:5000',
    level + '#room=other',
    '#chart=SOL:15m',
  ].map((text, i) => ({ id: 'host', name: 'Host', uid: String(i), text }))
  const board = { symbol: chart.sym, frame: chart.frame, lines: [], messages }
  const people = [{ id: 'me', name: 'Guest', draw: 0 }]
  const start = { id: 'me', host: 'host', board, people, revision: 1 }
  const draft = t.mock.fn()
  const request = t.mock.fn()
  get('message').value = 'Unsent note'
  attach({ chart, draft, select() {}, tools() {} }, { start, key: 'key', secret: 'seat', request })
  const [link, button, comment] = rows[0].body.children
  assert.equal(link.href, '/chart/SOL/15m' + level)
  assert.equal(comment.textContent, note)
  assert.equal(button.type, 'button')
  assert.equal(button.textContent, 'Draft')
  for (const row of rows.slice(1)) assert.equal(row.body.children.length, 0)
  assert.equal(draft.mock.callCount(), 0)

  for (const panel of [dialog, tradePanel]) {
    panel.open = true
    button.onclick()
    panel.open = false
  }
  chart.sym = 'BTC'
  button.onclick()
  chart.sym = 'SOL'
  chart.frame = '1h'
  button.onclick()
  chart.frame = '15m'
  chart.room.toggle(false)
  button.onclick()
  assert.equal(draft.mock.callCount(), 0)
  chart.room.toggle(true)
  button.onclick()
  assert.deepEqual(draft.mock.calls[0].arguments, [96.981])
  chart.setRoom(null)
  button.onclick()
  await setImmediate()
  assert.equal(draft.mock.callCount(), 1)
  assert.equal(get('message').value, 'Unsent note')
  assert.equal(request.mock.callCount(), 0)
})
