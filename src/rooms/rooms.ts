import { roomPath } from './invite.ts'
import type { Drawing } from '../chart/drawings.ts'
import type { Ticker } from '../market/assets.ts'
import type { Frame } from '../market/timeline.ts'
import type { Chart } from '../chart/chart.ts'
import type {
  RequestRoom,
  Room,
  Joined,
  Peer,
  Sync,
  Message,
  Line,
  Board,
  Mutation,
  Cursor,
  Update,
} from './protocol.ts'
import { $, on, html, setText, paperOnly } from '../ui/dom.ts'
import { dialog, close, notify, choice, confirmAction, tradePanel } from '../ui/dialogs.ts'
import { icon } from '../ui/icons.ts'
import { roomTrades } from './room-trades.ts'
import { links } from './links.ts'
import { pointers, position, sample } from './pointers.ts'

const uuid = () => crypto.randomUUID()
const safe = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const person = (id: string, room: Room) => room.people.find((p) => p.id === id)
export interface RoomContext {
  chart: Chart
  select: (symbol: Ticker, frame: Frame) => void
  tools: (show: boolean) => void
}
interface Session {
  key: string
  secret: string
  name: string
  start: Joined
  request: RequestRoom
  saveImage: (e: MouseEvent) => void
}
export function attach(
  { chart, select, tools }: RoomContext,
  { key, secret, name, start, request, saveImage }: Session,
) {
  const entry = $('share'),
    badge = $('roomCount')
  const owner = start.id === start.host
  const previousView = { symbol: chart.sym, frame: chart.frame },
    hidden = chart.hidden
  const markers = roomTrades(start.id, wake, (trades) => {
    room.trades = trades
    chart.refreshTrades()
  })
  const room: Room = {
    redraw: (project) => overlay.redraw(project),
    trades: [],
    shareTrade(trade) {
      if (!stopped && trade.symbol === chart.sym) markers.share(trade)
    },
    key,
    me: start.id,
    owner,
    people: start.people || [{ id: start.id, draw: 1, name, seen: Date.now() }],
    toggle,
    edit,
    move,
    view,
    lines,
  }
  sessionStorage.setItem('room:' + key, secret)
  const panel = document.createElement('aside')
  panel.id = 'roomPanel'
  panel.setAttribute('aria-label', 'Chart room')
  panel.innerHTML = `
      <div class="roomHead"><div><h2>Chart room</h2><small id="roomStatus">Connecting…</small></div>
        <button class="icon" id="hideRoom" aria-label="Hide room">${icon('x')}</button></div>
      <div class="roomLinks">
        <button id="copyLink">${icon('link')}<span>Copy link</span></button>
        <button id="roomImage" aria-label="Save chart image">${icon('download')}Save image</button>
      </div>
      <input id="shareURL" readonly aria-label="Room link" hidden>
      <div id="roster"></div>
      <div id="messages" role="log" aria-label="Room chat"><small>Start the conversation</small></div>
      <form id="compose"><input id="message" autocomplete="off" aria-label="Message" placeholder="Message the room" maxlength="500">
      <button aria-label="Send message" disabled>${icon('send')}</button></form>
      <div class="between roomActions"><button id="sharing">Share my trades</button><button id="leaveRoom">${owner ? 'End room' : 'Leave room'}</button></div>`
  document.body.append(panel)
  let revision = 0,
    board: Board,
    peopleKey: string,
    activeUntil = 0,
    timer: number,
    due = Infinity,
    busy = false,
    urgent = false,
    stopped = false,
    errors = 0
  const removing = new Set<string>()
  let pending: Line[] = [],
    visible: Line[] = [],
    mutations = Promise.resolve(),
    lastSend = -Infinity,
    sendTimer: number | undefined,
    cursor: Cursor | null = null,
    dirty = false,
    lastPulse = new Map<string, number>()
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  const overlay = pointers(chart, room)
  const direct = links(start.host, start.id, request, overlay.receive, () => wake(8))
  function toggle(show = panel.inert) {
    const plot = chart.el
    const before = plot.clientWidth
    document.body.classList.toggle('chatting', show)
    panel.inert = !show
    // Resize the backing canvases once, then ease only the composited surface.
    const after = plot.clientWidth
    if (after && before !== after && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      chart.resize()
      plot.animate([{ transform: 'scaleX(' + before / after + ')' }, { transform: 'none' }], {
        duration: show ? 210 : 155,
        easing: 'cubic-bezier(.22,.85,.25,1)',
      })
    }
    entry.setAttribute('aria-expanded', String(show))
    if (show) {
      entry.classList.remove('unread')
      $('messages').scrollTop = $('messages').scrollHeight
    }
  }
  function updateStatus() {
    const n = room.people.length
    if (badge.textContent !== String(n)) {
      setText(badge, String(n))
      entry.setAttribute(
        'aria-label',
        'Share · ' + n + (n === 1 ? ' person' : ' people') + ' in chart room',
      )
    }
    const status = $('roomStatus')
    const connection = room.people.some((p) => p.id !== room.me && direct.has(p.id))
      ? 'Direct connection'
      : 'Server connection'
    if (status.title !== connection) status.title = connection
    setText(
      status,
      errors
        ? 'Reconnecting…'
        : !person(start.host, room)
          ? 'Host offline'
          : n === 1
            ? 'Waiting for guests'
            : n + ' here',
    )
  }
  function roster(people: Peer[], payload?: Sync) {
    markers.received(people, payload)
    room.people = people
    const me = person(room.me, room)
    if (room.allowed !== !!me?.draw) {
      room.allowed = !!me?.draw
      tools(false)
      $('draw').textContent = room.allowed ? 'Draw' : 'View only'
      $('draw').setAttribute(
        'aria-label',
        room.allowed ? 'Drawing tools' : 'View only. Ask the host for drawing access.',
      )
      $('t-trash').hidden = !owner
    }
    const next = people.map((p) => p.id + p.draw).join()
    if (peopleKey === next) return
    peopleKey = next
    for (const id of lastPulse.keys()) if (!person(id, room)) lastPulse.delete(id)
    html(
      'roster',
      people
        .map((p) => {
          const isHost = p.id === start.host
          const role = isHost ? 'Host' : p.draw ? 'Can draw' : 'View only'
          const label =
            p.id === room.me
              ? isHost && p.name === 'Host'
                ? 'You'
                : safe(p.name) + ' · You'
              : safe(p.name)
          const control =
            owner && !isHost
              ? `<button data-peer="${p.id}" aria-label="Allow ${label.replaceAll('"', '&quot;')} to draw" role="switch" aria-checked="${!!p.draw}">${role}<span class="toggle"></span></button>`
              : `<small>${role}</small>`
          return `<div><span>${label}</span>${control}</div>`
        })
        .join(''),
    )
    overlay.redraw()
    updateStatus()
  }
  const box = $('messages'),
    outbox = new Map<string, HTMLParagraphElement>()
  function bubble(m: Pick<Message, 'id' | 'text'> & { name?: string }) {
    const node = document.createElement('p')
    const label = document.createElement('small')
    label.textContent =
      m.id === room.me ? 'You' : m.name + (m.id === start.host && m.name !== 'Host' ? ' · Host' : '')
    node.append(label, m.text)
    return node
  }
  function chat(messages: Message[], old?: Message[]) {
    const last = messages.at(-1)
    if (!last || (last.uid && last.uid === old?.at(-1)?.uid)) return
    const bottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48
    if (panel.inert && last.id !== room.me) entry.classList.add('unread')
    // Reuse existing bubbles, including local messages awaiting confirmation.
    const lastIndex = old?.length ? messages.findIndex((m) => m.uid && m.uid === old.at(-1)!.uid) : -1
    if (lastIndex < 0) box.replaceChildren()
    else for (let i = lastIndex + 1; i < (old?.length ?? 0); i++) box.firstChild?.remove()
    for (let i = lastIndex + 1; i < messages.length; i++) {
      const m = messages[i],
        optimisticBubble = outbox.get(m.uid)
      if (optimisticBubble) {
        optimisticBubble.classList.remove('sending')
        outbox.delete(m.uid)
      }
      box.append(optimisticBubble || bubble(m))
    }
    for (const node of outbox.values()) box.append(node)
    updateSend()
    if (bottom || last.id === room.me) box.scrollTop = box.scrollHeight
  }
  function lines() {
    if (!board) return
    const shared = board.lines.filter((l) => l.symbol === chart.sym)
    visible = shared
      .concat(pending.filter((l) => l.symbol === chart.sym && !shared.some((s) => s.uid === l.uid)))
      .filter((l) => !removing.has(l.uid))
    chart.drawings = visible
    chart.updateDrawings()
    overlay.reconcile()
  }
  function apply(data: Update) {
    if (data.revision <= revision || (!data.board && !data.delta)) return
    const old = board
    if (data.delta) {
      if (data.revision !== revision + 1) return wake()
      const { op, item } = data.delta
      board =
        op === 'chat'
          ? { ...old, messages: [...old.messages, item].slice(-80) }
          : { ...old, lines: [...old.lines, item] }
    } else if (data.board) board = data.board
    revision = data.revision
    if (old?.symbol !== board.symbol || old?.frame !== board.frame)
      history.replaceState(null, '', roomPath(board.symbol, board.frame) + '#room=' + key)
    if (old?.messages !== board.messages) chat(board.messages, old?.messages)
    if (follow(!old)) return
    if (old?.lines !== board.lines) lines()
  }
  function follow(initial = false) {
    if ((owner && !initial) || tradePanel.open || (dialog.open && !dialog.inert)) return false
    if (chart.sym === board.symbol && chart.frame === board.frame) return false
    select(board.symbol, board.frame)
    return true
  }
  function mutate(
    op: Mutation,
    params: {
      symbol?: Ticker
      frame?: Frame
      line?: Drawing
      uid?: string
      text?: string
      allow?: boolean
      peer?: string
    },
    removed?: string[],
  ) {
    mutations = mutations
      .then(async () => {
        if (stopped) return
        const data = await request(op, { ...params, revision, delta: true })
        if (stopped) return
        apply(data)
        if (data.people) roster(data.people)
        direct.send({ refresh: true })
        wake(30)
      })
      .catch((e) => {
        if (!stopped) {
          notify(e.message)
          if (op === 'view') select(board.symbol, board.frame)
          if (op === 'chat') {
            if (e.status === 429) {
              clearTimeout(cooldown)
              cooldown = setTimeout(() => {
                cooldown = undefined
                updateSend()
              }, e.retry)
            }
            outbox.get(params.uid!)?.remove()
            outbox.delete(params.uid!)
            if (!input.value) input.value = params.text ?? ''
            updateSend()
          }
          wake()
        }
      })
      .finally(() => {
        if (stopped) return
        if (removed) {
          for (const uid of removed) removing.delete(uid)
          lines()
        }
        if (op === 'add') {
          pending = pending.filter((p) => p.uid !== params.uid!)
          if (!board.lines.some((l) => l.uid === params.uid!)) lines()
        }
      })
  }
  function view(symbol: Ticker, frame: Frame) {
    if (owner && (symbol !== chart.sym || frame !== chart.frame)) mutate('view', { symbol, frame })
  }
  function edit(op: 'add' | 'clear' | 'undo', line?: Drawing) {
    if (!room.allowed) return notify('Ask the host for drawing access')
    if (op === 'clear' && !owner) return
    const symbol = chart.sym
    if (line) {
      line.points = sample(line.points, 1024)
      const uid = uuid()
      pending.push({ ...line, uid, symbol, id: room.me })
      lines()
      if (room.people.length > 1) {
        const draft = { ...line, uid, points: sample(line.points, 64) }
        direct.send({ from: room.me, cursor: { symbol, p: line.points.at(-1)!, line: draft } })
        lastSend = performance.now()
      }
      mutate(op, { line, symbol, uid })
    } else {
      // Target exactly what the user saw, even if another stroke arrives during undo.
      const targets = visible.filter((l) => l.symbol === symbol && (op === 'clear' || l.id === room.me))
      const removed = (op === 'clear' ? targets : targets.slice(-1)).map((l) => l.uid)
      if (!removed.length) return
      for (const uid of removed) removing.add(uid)
      lines()
      mutate(op, { symbol, uid: op === 'undo' ? removed[0] : undefined }, removed)
    }
  }
  function move() {
    if (sendTimer !== undefined || room.people.length < 2) return
    // Prioritize ink over passive motion as the room grows.
    const elapsed = performance.now() - lastSend
    const interval = room.people.length > 4 && !chart.points.length ? 33 : 16
    if (elapsed >= interval - 1) sendPosition()
    else sendTimer = setTimeout(sendPosition, interval - elapsed)
  }
  function sendPosition() {
    sendTimer = undefined
    const next = position(chart)
    if (
      !next?.line &&
      !cursor?.line &&
      next?.symbol === cursor?.symbol &&
      next?.p[0] === cursor?.p[0] &&
      next?.p[1] === cursor?.p[1]
    )
      return
    lastSend = performance.now()
    cursor = next
    direct.send({ from: room.me, cursor })
    if (room.people.some(relayed)) {
      dirty = true
      if (!errors && lastSend > activeUntil) wake()
      activeUntil = lastSend + 1200
    }
  }
  function relayed(p: Peer) {
    return p.id !== room.me && (!direct.has(p.id) || (!owner && p.id !== start.host && !p.linked))
  }
  function nextSync(started: number) {
    if (errors) return Math.min(8000, 700 * 2 ** errors)
    if (urgent) return 0
    if (document.hidden) return 3500
    if (room.people.some(relayed)) {
      // Include transit time in the active polling budget; never overlap requests.
      const now = performance.now()
      return now < activeUntil ? Math.max(16, 110 - (now - started)) : 380
    }
    return owner ? 900 : 1800
  }
  function wake(delay = 0) {
    if (stopped) return
    if (busy) {
      urgent = true
      return
    }
    const at = performance.now() + delay
    if (at >= due) return
    due = at
    clearTimeout(timer)
    timer = setTimeout(sync, delay)
  }
  async function sync() {
    const started = performance.now()
    due = Infinity
    busy = true
    try {
      const payload: Sync = {
        revision,
        delta: true,
        answered: direct.answered(),
        linked: !owner && direct.has(start.host),
      }
      if (dirty) {
        payload.cursor = cursor
        dirty = false
      }
      markers.prepare(payload)
      const data = await request('sync', payload)
      if (stopped) return
      errors = 0
      if (!data.people) throw Error('Invalid roster')
      roster(data.people, payload)
      if (payload.trades) direct.send({ refresh: true })
      apply(data)
      direct.sync(data.people)
      for (const p of data.people) {
        if (!relayed(p) || lastPulse.get(p.id) === p.seen) continue
        if (p.cursor) activeUntil = performance.now() + 1200
        lastPulse.set(p.id, p.seen)
        overlay.receive(p.id, p.cursor ? JSON.parse(p.cursor) : null)
      }
    } catch (e) {
      if (stopped) return
      if (e instanceof Error && 'status' in e) {
        if (e.status === 410) return finish(e.message)
        if (e.status === 403) return finish('Session expired. Select Share to rejoin.', true)
      }
      errors++
    } finally {
      busy = false
      if (!stopped) {
        updateStatus()
        wake(nextSync(started))
        urgent = false
      }
    }
  }
  function finish(msg: string, canRejoin = false) {
    if (stopped) return
    stopped = true
    lifecycle.abort()
    clearTimeout(copiedTimer)
    clearTimeout(cooldown)
    document.body.classList.remove('chatting')
    clearTimeout(sendTimer)
    clearTimeout(timer)
    direct.close()
    overlay.close()
    if (!canRejoin) {
      sessionStorage.removeItem('room:' + key)
      history.replaceState(null, '', '/app')
    }
    chart.setRoom(null)
    if (room.trades.length) chart.refreshTrades()
    tools(false)
    $('draw').textContent = 'Draw'
    $('draw').setAttribute('aria-label', 'Drawing tools')
    $('t-trash').hidden = false
    chart.hidden = hidden
    html('t-eye', icon(hidden ? 'hide' : 'eye'))
    badge.textContent = ''
    entry.classList.remove('joined', 'unread')
    entry.removeAttribute('aria-expanded')
    entry.removeAttribute('aria-controls')
    entry.setAttribute('aria-label', 'Share')
    entry.setAttribute('aria-haspopup', 'dialog')
    panel.remove()
    chart.updateDrawings()
    const restore = () => {
      if (!chart.room) select(previousView.symbol, previousView.frame)
    }
    if (tradePanel.open) tradePanel.addEventListener('close', restore, { once: true })
    else restore()
    notify(msg)
  }
  async function leave() {
    try {
      await request(owner ? 'end' : 'leave')
      finish(owner ? 'Room ended' : 'You left the room')
    } catch (e) {
      if (!owner || (e instanceof Error && 'status' in e && e.status === 410))
        finish('You left the room')
      else notify('Could not end room. Try again.')
    }
  }
  const escape = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]') && !panel.inert) {
      e.stopImmediatePropagation()
      toggle(false)
    }
  }
  document.addEventListener('keydown', escape, { capture: true, signal })
  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) wake()
    },
    { signal },
  )
  for (const modal of [dialog, tradePanel]) modal.addEventListener('close', () => follow(), { signal })
  on('hideRoom', () => toggle(false))
  on('sharing', () => {
    const { sharing, muted } = markers
    choice(
      'Share my trades',
      [
        ['paper', 'Share my paper trades', '', sharing.paper],
        ...(paperOnly ? [] : [['live', 'Share my live trades', '', sharing.live] as const]),
        ...room.people
          .filter((p) => p.id !== room.me)
          .map((p): [string, string, string, boolean] => [
            p.id,
            'Show trades from ' + safe(p.name),
            '',
            !muted.has(p.id),
          ]),
      ],
      (option) => {
        if (stopped) return
        markers.toggle(option)
        const modes = (['paper', 'live'] as const).filter((mode) => sharing[mode])
        setText($('sharing'), modes.length ? 'Sharing ' + modes.join(' & ') : 'Share my trades')
      },
      true,
    )
    const note = document.createElement('p')
    note.textContent =
      'Choose which new buys and sells to show in this room. Amounts and wallet addresses stay private.'
    $('content').prepend(note)
  })
  on('leaveRoom', () =>
    owner
      ? confirmAction(
          'End room for everyone?',
          'Keep room open',
          'End room and delete chat and drawings',
          (confirmed) => {
            close()
            if (confirmed) leave()
          },
        )
      : leave(),
  )
  on('roster', (e) => {
    const b = (e.target as Element).closest('button')
    if (!b) return
    const allow = b.getAttribute('aria-checked') !== 'true'
    b.disabled = true
    b.setAttribute('aria-checked', String(allow))
    b.firstChild!.textContent = allow ? 'Can draw' : 'View only'
    mutate('access', { peer: b.dataset.peer, allow })
    mutations.finally(() => {
      if (!b.isConnected) return
      b.disabled = false
      b.setAttribute('aria-checked', String(!allow))
      b.firstChild!.textContent = allow ? 'View only' : 'Can draw'
    })
  })
  let copiedTimer: number
  async function copyLink() {
    const url = location.origin + roomPath(board.symbol, board.frame) + '#room=' + key
    const input = $('shareURL')
    const label = $('copyLink').querySelector('span')!
    try {
      await navigator.clipboard.writeText(url)
      if (stopped) return
      input.hidden = true
      setText(label, 'Copied')
      clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => setText(label, 'Copy link'), 1800)
    } catch {
      if (stopped) return
      input.hidden = false
      input.value = url
      input.select()
    }
  }
  on('copyLink', copyLink)
  on('roomImage', saveImage)
  const input = $('message'),
    send = $('compose').querySelector('button')!
  let cooldown: number | undefined
  function updateSend() {
    send.disabled = cooldown !== undefined || outbox.size >= 4 || !input.value.trim()
  }
  input.oninput = updateSend
  send.onpointerdown = (e) => e.preventDefault()
  $('compose').onsubmit = (e) => {
    e.preventDefault()
    const text = input.value.trim()
    if (!text || send.disabled) return
    input.value = ''
    const uid = uuid(),
      node = bubble({ id: room.me, text })
    node.classList.add('sending')
    outbox.set(uid, node)
    updateSend()
    box.querySelector(':scope > small')?.remove()
    box.append(node)
    box.scrollTop = box.scrollHeight
    mutate('chat', { text, uid })
  }
  entry.classList.add('joined')
  entry.removeAttribute('aria-haspopup')
  entry.setAttribute('aria-controls', panel.id)
  chart.hidden = false
  html('t-eye', icon('eye'))
  chart.setRoom(room)
  roster(room.people)
  apply(start)
  toggle(true)
  direct.sync(room.people)
  wake()
  if (start.room) copyLink()
}
