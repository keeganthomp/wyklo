import { HttpError } from '../shared/api.ts'
import { roomSize, roomText } from '../shared/limits.ts'
import { ease, reducedMotion } from '../shared/motion.ts'
import { hasShareSheet, roomLink } from './invite.ts'
import { sameStroke, type Drawing } from '../chart/drawings.ts'
import type { Ticker } from '../market/assets.ts'
import type { Frame } from '../market/timeline.ts'
import type { Chart } from '../chart/chart.ts'
import {
  isViewport,
  type RequestRoom,
  type Room,
  type Joined,
  type Peer,
  type Sync,
  type Message,
  type Line,
  type Board,
  type Mutation,
  type Cursor,
  type Update,
} from './protocol.ts'
import { $, on, html, setText, paperOnly } from '../ui/dom.ts'
import { changeDock } from '../ui/dock.ts'
import { dialog, close, notify, choice, confirmAction, tradePanel } from '../ui/dialogs.ts'
import { icon } from '../ui/icons.ts'
import { qrCode } from '../ui/qr.ts'
import { roomTrades } from './room-trades.ts'
import { links } from './links.ts'
import { pointers, position, sample } from './pointers.ts'
import { pinnedLocation, describe, fragment } from '../chart/location.ts'
import { messageBody, preview } from './level.ts'
import { roomView, blocked } from './follow.ts'
import { forgetSeat, takeSeat } from './seat.ts'
import { syncDelay } from './sync.ts'
import { roomSheet } from './sheet.ts'

const emptyChat = 'Start the conversation'
const uuid = () => crypto.randomUUID()
interface Correction {
  before: Line
  after: Line
  // A newer addition should undo first, even when the moved line is older.
  tail: string
}
const safe = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const person = (id: string, room: Room) => room.people.find((p) => p.id === id)
export interface RoomContext {
  draft: (price: number) => void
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
  created?: boolean
  // Settles once a new room's link is on the clipboard.
  copied?: Promise<void>
}
export function attach(
  { chart, select, tools, draft: draftOrder }: RoomContext,
  { key, secret, name, start, request, saveImage, created, copied }: Session,
) {
  const entry = $('share')
  const badge = $('roomCount')
  const owner = start.id === start.host
  const shareSheet = hasShareSheet()
  const previousView = { symbol: chart.sym, frame: chart.frame }
  const hidden = chart.hidden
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
    viewport: () => views.viewport(),
    detach: () => views.detach(),
    edit,
    move,
    view,
    lines,
  }
  const panel = document.createElement('aside')
  // A new session can start before the previous panel has finished leaving.
  $('roomPanel')?.remove()
  panel.id = 'roomPanel'
  panel.inert = true
  panel.setAttribute('aria-label', 'Chart room')
  panel.innerHTML = `
      <button id="roomGrip"></button>
      <div class="roomHead">
        <button id="roomDetails" aria-controls="roomOptions" aria-expanded="false" title="People and room settings">${icon('people')}<span id="roomStatus" class="waiting">Connecting…</span>${icon('down')}</button>
        <div class="spacer"></div>
        <button id="followHost" hidden aria-pressed="false">Follow host</button>
        <button id="resizeRoom" class="icon">${icon('expand')}${icon('reduce')}</button>
        <button class="icon" id="hideRoom" aria-label="Hide room" title="Hide room">${icon('x')}</button></div>
      <div id="roomOptions" hidden>
      <div class="roomLinks">
        <button id="copyLink">${icon('link')}<span>Copy invite link</span></button>
        <button id="roomImage" aria-label="Save chart image">${icon('download')}Save image</button>
      </div>
      <input id="shareURL" readonly aria-label="Room link" hidden>
      <div id="roster" role="region" aria-label="Participants" tabindex="0"></div>
      ${owner ? '<button id="roomOpen" class="between" role="switch" aria-checked="true">Let new people join<span class="toggle"></span></button><button id="roomDraw" class="between" role="switch" aria-checked="true">Let new people draw<span class="toggle"></span></button>' : ''}
      <div class="between roomActions"><button id="sharing" aria-haspopup="dialog">Share my trades</button><button id="leaveRoom">${owner ? 'End room' : 'Leave room'}</button></div>
      </div>
      <button id="roomLatest"><span id="latestAuthor"></span> <span id="latestText">${emptyChat}</span></button>
      <div id="invite" hidden>
        <div id="inviteCode"></div>
        <p>Scan to join from a phone, or send the link. Anyone with it can join.</p>
        <button id="sendInvite" class="primary">${shareSheet ? icon('share') + 'Send invite' : icon('link') + '<span>Copy invite link</span>'}</button>
      </div>
      <div id="messages" role="log" aria-label="Room chat" tabindex="0"><small>${emptyChat}</small></div>
      <button id="newMessages" aria-controls="messages" hidden>New messages ${icon('down')}</button>
      <button id="attachment" hidden title="Remove price"><span></span>${icon('x')}</button>
      <form id="compose"><input id="message" autocomplete="off" aria-label="Message" placeholder="Message the room" maxlength="${roomText.message}" enterkeyhint="send" dir="auto">
      <button aria-label="Send message" title="Send message" disabled>${icon('send')}</button></form>`
  document.body.append(panel)
  let revision = 0
  let board: Board
  let peopleKey: string
  let activeUntil = 0
  let timer: number
  let due = Infinity
  let busy = false
  let urgent = false
  let stopped = false
  let errors = 0
  const removing = new Set<string>()
  const moving = new Set<Correction>()
  const corrections: Correction[] = []
  let pending: Line[] = []
  let visible: Line[] = []
  let mutations = Promise.resolve()
  let lastSend = -Infinity
  let sendTimer: number | undefined
  let settleTimer: number | undefined
  let connectUntil = 0
  let informedUntil = 0
  let cursor: Cursor | null = null
  let dirty = false
  let usingRelay = false
  const lastPulse = new Map<string, number>()
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  takeSeat(key, secret, owner, signal)
  const sheet = roomSheet(panel, signal)
  const overlay = pointers(chart, room)
  const views = roomView(
    chart,
    owner,
    (viewport) => {
      direct.view(viewport)
      publishMotion()
    },
    signal,
  )
  const direct = links(
    start.host,
    start.id,
    request,
    overlay.receive,
    () => wake(8),
    views.receive,
    wrote,
    (news) => {
      informedUntil = performance.now() + 4500
      if (news.revision > revision || news.people !== peopleKey) wake()
    },
  )
  function toggle(show = panel.inert) {
    if (!show) sheet.close()
    changeDock(panel, () => {
      document.body.classList.toggle('chatting', show)
      panel.inert = !show
    })
    entry.setAttribute('aria-expanded', String(show))
    entry.title = show ? 'Hide room chat' : 'Show room chat'
    if (show) {
      entry.classList.remove('unread')
      if (following) box.scrollTop = box.scrollHeight
    }
  }
  const writing = new Map<string, number>()
  let writingTimer: number | undefined
  function wrote(id: string) {
    if (stopped || !person(id, room)) return
    writing.set(id, performance.now() + 3000)
    updateStatus()
  }
  function writers() {
    clearTimeout(writingTimer)
    const now = performance.now()
    let next = Infinity
    for (const [id, until] of writing)
      if (until <= now || !person(id, room)) writing.delete(id)
      else next = Math.min(next, until)
    if (writing.size) writingTimer = setTimeout(updateStatus, next - now + 1)
    if (writing.size > 1) return 'Several people are typing'
    const [id] = writing.keys()
    return id && person(id, room)!.name + ' is typing'
  }
  function updateStatus() {
    const n = room.people.length
    if (badge.textContent !== String(n)) {
      setText(badge, String(n))
      entry.setAttribute(
        'aria-label',
        'Chat · ' + n + (n === 1 ? ' person' : ' people') + ' in chart room',
      )
    }
    const status = $('roomStatus')
    views.status(!!person(start.host, room))
    const connection = room.people.some((p) => p.id !== room.me && direct.has(p.id))
      ? 'Live connection'
      : 'Server connection'
    if (status.title !== connection) status.title = connection
    const typing = writers()
    status.classList.toggle('waiting', !!errors || !!typing)
    setText(
      status,
      errors
        ? 'Reconnecting…'
        : !person(start.host, room)
          ? 'Host offline'
          : n === 1
            ? locked
              ? 'Closed to new people'
              : 'Waiting for guests'
            : typing ||
              (n === 2 ? 'With ' + room.people.find((p) => p.id !== room.me)!.name : n + ' here'),
    )
    $('invite').hidden = !owner || n > 1 || locked
    drawCode()
  }
  const link = () => location.origin + roomLink(board.symbol, board.frame, key)
  let drawn = ''
  function drawCode() {
    if (!board || shareSheet || $('invite').hidden || drawn === link()) return
    drawn = link()
    html('inviteCode', qrCode(drawn))
  }
  let locked = false
  function setLocked(next: boolean) {
    if (owner) $('roomOpen').setAttribute('aria-checked', String(!next))
    if (locked === next) return
    locked = next
    updateStatus()
  }
  let viewOnly = false
  function setRules(data: Pick<Update, 'locked' | 'viewOnly'>) {
    if (data.locked !== undefined) setLocked(data.locked)
    if (data.viewOnly === undefined) return
    viewOnly = data.viewOnly
    if (owner) $('roomDraw').setAttribute('aria-checked', String(!viewOnly))
  }
  function roster(people: Peer[], payload?: Sync) {
    markers.received(people, payload)
    if (owner && peopleKey) for (const p of people) if (!person(p.id, room)) notify(p.name + ' joined')
    room.people = people
    const me = person(room.me, room)
    if (room.allowed !== !!me?.draw) {
      const changed = room.allowed !== undefined
      room.allowed = !!me?.draw
      tools(false)
      $('draw').hidden = !room.allowed
      if (changed) notify(room.allowed ? 'You can draw now' : 'The host turned off drawing for you')
      $('t-trash').hidden = !owner
    }
    const next = people.map((p) => p.id + p.draw).join()
    // A channel can drop without a membership change. Seed the fallback
    // with the current frame instead of waiting for the next heartbeat.
    if (owner) {
      const relay = room.people.some(relayed)
      if (relay && !usingRelay && views.current()) publishMotion()
      usingRelay = relay
    }
    if (peopleKey === next) return
    peopleKey = next
    // Setting up a direct channel takes a few exchanges through the server. Hurry them along.
    connectUntil = performance.now() + 4000
    for (const id of lastPulse.keys()) if (!person(id, room)) lastPulse.delete(id)
    html(
      'roster',
      people
        .map((p) => {
          const isHost = p.id === start.host
          // Only the host needs the label, beside the switch that changes it.
          const role = isHost ? 'Host' : p.draw ? 'Can draw' : owner ? 'View only' : ''
          const label =
            p.id === room.me
              ? isHost && p.name === 'Host'
                ? 'You'
                : safe(p.name) + ' · You'
              : safe(p.name)
          const control =
            owner && !isHost
              ? `<button data-peer="${p.id}" aria-label="Allow ${label.replaceAll('"', '&quot;')} to draw" role="switch" aria-checked="${!!p.draw}">${role}<span class="toggle"></span></button><button class="icon" data-remove="${p.id}" aria-label="Remove ${label.replaceAll('"', '&quot;')}" title="Remove">${icon('x')}</button>`
              : `<small>${role}</small>`
          return `<div><span>${label}</span>${control}</div>`
        })
        .join(''),
    )
    overlay.redraw()
    updateStatus()
  }
  interface Draft {
    node: HTMLParagraphElement
    retry?: HTMLButtonElement | null
    uncertainAt?: number
  }
  const box = $('messages')
  const jump = $('newMessages')
  const outbox = new Map<string, Draft>()
  const nearEnd = () => box.scrollHeight - box.scrollTop - box.clientHeight < 48
  // A keyboard, rotation or roster resize can change the visible history
  // without adding a message. Follow the bottom only if we were already there.
  let following = true
  box.addEventListener(
    'scroll',
    () => {
      following = nearEnd()
      if (following && !jump.hidden) jump.hidden = true
    },
    { passive: true, signal },
  )
  jump.onclick = () => {
    box.focus({ preventScroll: true })
    box.scrollTo({
      top: box.scrollHeight,
      behavior: reducedMotion() ? 'instant' : 'smooth',
    })
  }
  if (typeof ResizeObserver !== 'undefined') {
    const resize = new ResizeObserver(() => {
      if (following) box.scrollTop = box.scrollHeight
    })
    resize.observe(box)
    signal.addEventListener('abort', () => resize.disconnect(), { once: true })
  }
  function bubble(m: Pick<Message, 'id' | 'text'> & { name?: string }) {
    const node = document.createElement('p')
    const label = document.createElement('small')
    const body = messageBody(m.text, chart, sheet.peek, (price) => {
      if (!stopped && chart.room === room && !panel.inert) draftOrder(price)
    })
    if (m.id === room.me) node.classList.add('mine')
    label.textContent =
      m.id === room.me ? 'You' : m.name + (m.id === start.host && m.name !== 'Host' ? ' · Host' : '')
    node.append(label, body)
    return node
  }
  // Older messages glide up to make room. Nothing else in the panel moves.
  function hold() {
    const anchor = box.lastElementChild
    if (!anchor?.animate || panel.inert || reducedMotion()) return () => {}
    const before = anchor.getBoundingClientRect().top
    return () => {
      const nodes: Element[] = []
      for (let n: Element | null = anchor; n && nodes.length < 14; n = n.previousElementSibling)
        nodes.push(n)
      for (const n of nodes) for (const a of n.getAnimations()) if (a.id === 'glide') a.cancel()
      const distance = before - anchor.getBoundingClientRect().top
      if (distance < 1 || distance > box.clientHeight) return
      for (const n of nodes)
        n.animate([{ translate: `0 ${distance}px` }, {}], { id: 'glide', duration: 240, easing: ease })
    }
  }
  function chat(messages: Message[], old?: Message[]) {
    const last = messages.at(-1)
    const previous = old?.at(-1)
    const messageKey = (m: Message) => m.id + m.uid
    const current = new Set(messages.map(messageKey))
    // Older rows roll off the start. Removing someone takes theirs from anywhere.
    const rows = old ? [...box.children].slice(0, old.length) : []
    const survivors = rows.filter((_, i) => current.has(messageKey(old![i])))
    const retained = survivors.length
    const dropped = rows.length - retained
    const added = messages.length > retained
    if (!added && !dropped) return
    if (last) sheet.latest(last.id === room.me ? 'You' : last.name, preview(last.text))
    else sheet.latest('', emptyChat)
    if (added && writing.delete(last!.id)) updateStatus()
    const top = box.scrollTop
    const bottom = nearEnd()
    const settle = bottom && old ? hold() : undefined
    if (added && panel.inert && last!.id !== room.me) entry.classList.add('unread')
    // Preserve a reader's place as rows go. Anchor the last survivor because the first may regain a grouped sender label.
    const anchor = !bottom && dropped ? survivors.at(-1) : undefined
    const before = anchor?.getBoundingClientRect().top ?? 0
    if (!previous) box.querySelector(':scope > small')?.remove()
    if (dropped)
      for (const [i, row] of rows.entries()) if (!current.has(messageKey(old![i]))) row.remove()
    if (!messages.length && !outbox.size) html('messages', `<small>${emptyChat}</small>`)
    for (let i = retained; i < messages.length; i++) {
      const m = messages[i]
      const draft = m.id === room.me ? outbox.get(m.uid) : undefined
      if (draft) {
        draft.node.classList.remove('sending', 'failed')
        draft.node.firstElementChild!.textContent = 'You'
        draft.retry?.remove()
        outbox.delete(m.uid)
      }
      // Insert ahead of queued sends. Acknowledging a send in order needs no DOM move.
      const node = draft?.node ?? bubble(m)
      if (!bottom && m.id !== room.me) jump.hidden = false
      if (!draft && old && !panel.inert && bottom) node.classList.add('fresh')
      if (m.id !== room.me && messages[i - 1]?.id === m.id) node.classList.add('continued')
      const place = box.children[i]
      if (node !== place) box.insertBefore(node, place ?? null)
    }
    updateSend()
    if (bottom) {
      box.scrollTop = box.scrollHeight
      settle?.()
    } else if (dropped) box.scrollTop = anchor ? top + anchor.getBoundingClientRect().top - before : 0
  }
  function lines() {
    if (!board) return
    const shared = board.lines.filter((l) => l.symbol === chart.sym)
    visible = shared
      .concat(pending.filter((l) => l.symbol === chart.sym && !shared.some((s) => s.uid === l.uid)))
      .filter((l) => !removing.has(l.uid))
    for (const { before, after } of moving) {
      const index = visible.findIndex((l) => sameStroke(l, before))
      if (index !== -1) visible[index] = after
    }
    chart.drawings = visible
    chart.updateDrawings()
    overlay.reconcile()
  }
  function apply(data: Update) {
    if (data.revision <= revision) return
    const old = board
    if (data.board) board = data.board
    else {
      const changes = data.deltas ?? (data.delta ? [data.delta] : [])
      if (!changes.length) return
      const missing = data.revision - revision
      // A mutation can finish while a longer poll is in flight. Only apply
      // the unseen suffix and render each affected pane once.
      if (!old || missing > changes.length) return wake()
      board = { ...old }
      for (const change of changes.slice(-missing)) {
        if (change.op === 'chat') {
          if (board.messages === old.messages) board.messages = old.messages.slice()
          board.messages.push(change.item)
        } else {
          if (board.lines === old.lines) board.lines = old.lines.slice()
          board.lines.push(change.item)
        }
      }
      if (board.messages.length > roomSize.messages)
        board.messages = board.messages.slice(-roomSize.messages)
    }
    revision = data.revision
    if (old?.symbol !== board.symbol || old?.frame !== board.frame) {
      history.replaceState(null, '', link())
      drawCode()
    }
    if (old?.messages !== board.messages) chat(board.messages, old?.messages)
    if (follow(!old)) return
    if (old?.lines !== board.lines) lines()
  }
  function follow(initial = false) {
    if ((owner && !initial) || blocked()) return false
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
      rev?: number
      text?: string
      retryFrom?: number
      allow?: boolean
      peer?: string
      locked?: boolean
    },
    removed?: string[],
    expected?: Line,
  ) {
    let sentAt: number
    mutations = mutations
      .then(async () => {
        if (stopped) return
        // A queued move or undo can depend on an earlier optimistic change.
        if (expected && !board.lines.some((l) => sameStroke(l, expected)))
          throw Error('This drawing changed. Try again.')
        // A sync may have already confirmed this retry while another mutation was running.
        if (op === 'chat') {
          const draft = outbox.get(params.uid!)
          if (!draft) return
          if (cooldown !== undefined) return failed(params.uid!, params.text!, draft, false)
          sentAt = revision
        }
        const data = await request(op, { ...params, revision, delta: true, replay: true })
        if (stopped) return
        apply(data)
        if (data.people) roster(data.people)
        setRules(data)
        direct.send({ refresh: true })
        wake(30)
      })
      .catch((e) => {
        if (!stopped) {
          if (op === 'chat' && !outbox.has(params.uid!)) return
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
            const draft = outbox.get(params.uid!)!
            if (!e.status || e.status >= 500) draft.uncertainAt ??= sentAt
            failed(params.uid!, params.text!, draft, e.status === 412)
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
  function replace(before: Line, line: Drawing, tail: string, undo?: Correction) {
    const { uid, symbol } = before
    const rev = before.rev ?? 0
    const after = { ...before, points: line.points, rev: rev + 1 }
    const change = { before, after, tail }
    const record = { ...change }
    const index = undo ? corrections.indexOf(undo) : -1
    const prior = undo && corrections.findLast((c) => sameStroke(c.after, undo.before))
    if (undo) {
      corrections.splice(index, 1)
      // Undo creates a new revision. Carry it back to the next applicable undo.
      if (prior) prior.after = after
    } else {
      if (corrections.length === 64) corrections.shift()
      corrections.push(record)
    }
    moving.add(change)
    lines()
    mutate('replace', { symbol, uid, rev, line: after }, undefined, before)
    mutations = mutations.then(() => {
      moving.delete(change)
      if (stopped) return
      if (!board.lines.some((l) => sameStroke(l, after))) {
        // A rejected undo must not turn the next attempt into a deletion.
        if (undo && board.lines.some((l) => sameStroke(l, before))) {
          if (prior?.after === after) prior.after = undo.before
          if (corrections.length < 64) corrections.splice(index, 0, undo)
        }
        const i = corrections.indexOf(record)
        if (i !== -1) corrections.splice(i, 1)
      }
      lines()
    })
  }
  function edit(op: 'add' | 'clear' | 'undo' | 'replace', line?: Drawing) {
    if (!room.allowed) return notify('Ask the host for drawing access')
    if (op === 'clear' && !owner) return
    const symbol = chart.sym
    if (op === 'replace') {
      const before = visible.find((l) => l.uid === line?.uid && l.id === room.me && l.symbol === symbol)
      if (!line || !before || before.kind !== line.kind || (before.rev ?? 0) !== (line.rev ?? 0))
        return notify('This drawing changed. Try again.')
      return replace(before, line, visible.findLast((l) => l.id === room.me)!.uid)
    }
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
      if (!targets.length) return
      const last = op === 'undo' ? targets.at(-1) : undefined
      const undo = last && corrections.findLast((c) => c.before.symbol === symbol)
      if (last && undo?.tail === last.uid) {
        const current = targets.find((l) => sameStroke(l, undo.after))
        if (current) return replace(current, undo.before, last.uid, undo)
        corrections.splice(corrections.indexOf(undo), 1)
        return notify('This drawing changed. Undo skipped.')
      }
      const removed = last ? [last.uid] : targets.map((l) => l.uid)
      for (const uid of removed) removing.add(uid)
      lines()
      mutate(op, { symbol, uid: last?.uid, rev: last?.rev }, removed, last)
    }
  }
  function move() {
    if (sendTimer !== undefined || room.people.length < 2) return
    // Prioritize ink over passive motion when many people move at once.
    const elapsed = performance.now() - lastSend
    const interval = overlay.count() > 5 && !chart.points.length ? 33 : 16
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
    publishMotion()
    // Any one sample can be lost, and the last is where the cursor rests. Send that one twice.
    clearTimeout(settleTimer)
    settleTimer = setTimeout(() => direct.send({ from: room.me, cursor }), 120)
  }
  function publishMotion() {
    if (!room.people.some(relayed)) return
    dirty = true
    const now = performance.now()
    if (!errors && now >= activeUntil) wake()
    activeUntil = now + (direct.bridged() ? 120 : 1200)
  }
  function relayed(p: Peer) {
    return p.id !== room.me && (!direct.has(p.id) || (!owner && p.id !== start.host && !p.linked))
  }
  function nextSync(started: number) {
    const now = performance.now()
    return syncDelay({
      errors,
      urgent,
      hidden: document.hidden,
      owner,
      relay: room.people.some(relayed),
      linked: direct.bridged(),
      alone: owner && room.people.length === 1,
      connecting: now < connectUntil,
      informed: now < informedUntil,
      active: now < activeUntil,
      sending: dirty,
      drawing: !!chart.points?.length,
      elapsed: now - started,
    })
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
    const payload: Sync = {
      revision,
      delta: true,
      replay: true,
      viewport: views.current(),
      answered: direct.answered(),
      linked: !owner && direct.has(start.host),
    }
    try {
      if (dirty) {
        payload.cursor = cursor
        dirty = false
      }
      if ((owner || room.people.length > 1) && direct.needsRelay()) payload.relay = true
      markers.prepare(payload)
      const data = await request('sync', payload)
      if (stopped) return
      if (!data.people) throw Error('Invalid roster')
      errors = 0
      roster(data.people, payload)
      setRules(data)
      if (payload.trades || (owner && data.revision > revision && room.people.some(relayed)))
        direct.send({ refresh: true })
      apply(data)
      if (owner) direct.beacon({ revision, people: peopleKey })
      direct.sync(data.people, performance.now() - started, data.relay)
      for (const p of data.people) {
        if (p.id === room.me || lastPulse.get(p.id) === p.seen) continue
        // Remember superseded HTTP frames while direct, so a disconnect
        // cannot replay the last heartbeat over a more recent pan.
        lastPulse.set(p.id, p.seen)
        if (!relayed(p) || direct.bridged()) continue
        const motion = p.cursor ? JSON.parse(p.cursor) : null
        const changed =
          p.id === start.host && isViewport(motion?.viewport) && views.receive(motion.viewport)
        if (motion?.p || changed) activeUntil = performance.now() + 1200
        const accepted = overlay.receive(p.id, motion?.p ? motion : null)
        if (owner && accepted !== undefined) direct.relay(p.id, accepted)
      }
    } catch (e) {
      if (stopped) return
      if (payload.cursor !== undefined) dirty = true
      if (e instanceof HttpError) {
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
    clearTimeout(cooldown)
    clearTimeout(writingTimer)
    if (!panel.inert) toggle(false)
    clearTimeout(sendTimer)
    clearTimeout(settleTimer)
    clearTimeout(timer)
    direct.close()
    overlay.close()
    if (!canRejoin) {
      forgetSeat(key)
      history.replaceState(null, '', '/app')
    }
    chart.setRoom(null)
    if (room.trades.length) chart.refreshTrades()
    tools(false)
    $('draw').hidden = false
    $('t-trash').hidden = false
    chart.hidden = hidden
    html('t-eye', icon(hidden ? 'hide' : 'eye'))
    badge.textContent = ''
    entry.classList.remove('joined', 'unread')
    entry.removeAttribute('aria-expanded')
    entry.removeAttribute('aria-controls')
    entry.setAttribute('aria-label', 'Share')
    entry.removeAttribute('title')
    entry.setAttribute('aria-haspopup', 'dialog')
    // Detach the session immediately, but let the outgoing panel finish sliding.
    const exits = panel.getAnimations()
    if (exits.length) Promise.allSettled(exits.map((a) => a.finished)).then(() => panel.remove())
    else panel.remove()
    chart.updateDrawings()
    function restore() {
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
      if (!owner || (e instanceof HttpError && e.status === 410)) finish('You left the room')
      else notify('Could not end room. Try again.')
    }
  }
  function escape(e: KeyboardEvent) {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]') && !panel.inert) {
      e.stopImmediatePropagation()
      if (!sheet.back()) toggle(false)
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
  for (const modal of [dialog, tradePanel])
    modal.addEventListener(
      'close',
      () => {
        if (!follow()) views.viewport()
      },
      { signal },
    )
  on('hideRoom', () => toggle(false))
  function explain(text: string) {
    const note = document.createElement('p')
    note.className = 'dialogNote'
    note.textContent = text
    $('content').prepend(note)
  }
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
    explain(
      'Choose which new buys and sells to show in this room. Amounts and wallet addresses stay private.',
    )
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
  function remove(peer: string) {
    const guest = person(peer, room)
    if (!guest) return
    confirmAction(
      'Remove ' + guest.name + '?',
      'Keep them in the room',
      'Remove and delete what they posted',
      (confirmed) => {
        close()
        if (confirmed) mutate('remove', { peer })
      },
    )
    // They still have the link, so say what keeps them out.
    explain('New people can’t join until you turn that back on in room settings.')
  }
  if (owner) {
    on('roomOpen', () => {
      const next = !locked
      setLocked(next)
      mutate('lock', { locked: next })
    })
    on('roomDraw', () => {
      const allow = viewOnly
      setRules({ viewOnly: !allow })
      mutate('access', { allow })
    })
  }
  on('roster', (e) => {
    const b = (e.target as Element).closest('button')
    if (!b) return
    if (b.dataset.remove) return remove(b.dataset.remove)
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
  async function copyLink(copying?: Promise<void>, button = $('copyLink')) {
    const url = link()
    const input = $('shareURL')
    const label = button.querySelector('span')!
    try {
      await (copying ?? navigator.clipboard.writeText(url))
      if (stopped) return
      if (copying) notify('Room link copied. Send it to anyone.')
      input.hidden = true
      setText(label, 'Copied')
      setTimeout(() => setText(label, 'Copy invite link'), 1800)
    } catch {
      if (stopped) return
      if (panel.inert) toggle(true)
      sheet.details(true)
      input.hidden = false
      input.value = url
      input.select()
    }
  }
  async function openShareSheet() {
    try {
      await navigator.share({ url: link() })
    } catch (e) {
      // Closing the sheet is a choice. Anything else still needs a way to send the link.
      return e instanceof Error && e.name === 'AbortError'
    }
    return true
  }
  on('copyLink', () => copyLink())
  on('sendInvite', async () => {
    if (!shareSheet) return copyLink(undefined, $('sendInvite'))
    if (!(await openShareSheet())) copyLink()
  })
  on('roomImage', saveImage)
  const input = $('message')
  const send = $('compose').querySelector('button')!
  let cooldown: number | undefined
  let pin = ''
  const attachment = $('attachment')
  function clearPin() {
    pin = ''
    attachment.hidden = true
    input.maxLength = roomText.message
    updateSend()
  }
  attachment.onclick = clearPin
  $('roomPin').addEventListener(
    'click',
    () => {
      const level = pinnedLocation(chart)
      if (!level || stopped) return
      const token = fragment(level)
      const available = roomText.message - token.length - 1
      if (panel.inert) toggle(true)
      sheet.conversation()
      if (input.value.length > available) return notify('Shorten your message to attach this price')
      pin = token
      input.maxLength = available
      const label = describe(level)
      setText(attachment.querySelector('span')!, label)
      attachment.setAttribute('aria-label', 'Remove ' + label)
      attachment.hidden = false
      updateSend()
      input.focus({ preventScroll: true })
    },
    { signal },
  )
  function updateSend() {
    let pendingCount = 0
    for (const draft of outbox.values()) if (draft.retry === undefined) pendingCount++
    const limited = cooldown !== undefined || pendingCount >= 4
    send.disabled = limited || (!pin && !input.value.trim())
    for (const { retry } of outbox.values()) if (retry) retry.disabled = limited
  }
  function failed(uid: string, text: string, draft: Draft, expired: boolean) {
    const bottom = nearEnd()
    const { node } = draft
    node.classList.remove('sending')
    node.classList.add('failed')
    node.firstElementChild!.textContent = expired
      ? 'You · Too old to verify delivery'
      : draft.uncertainAt === undefined
        ? 'You · Not sent'
        : 'You · Delivery unconfirmed'
    sheet.latest(node.firstElementChild!.textContent, preview(text))
    if (expired) {
      draft.retry = null
    } else {
      const retry = (draft.retry = document.createElement('button'))
      retry.textContent = 'Retry'
      retry.setAttribute('aria-label', 'Retry sending ' + preview(text).slice(0, 50))
      retry.onpointerdown = (event) => event.preventDefault()
      retry.onclick = () => {
        if (retry.disabled || draft.retry !== retry || !outbox.has(uid)) return
        retry.remove()
        draft.retry = undefined
        node.firstElementChild!.textContent = 'You'
        node.classList.remove('failed')
        node.classList.add('sending')
        updateSend()
        mutate('chat', { text, uid, retryFrom: draft.uncertainAt })
      }
      node.append(retry)
    }
    updateSend()
    if (bottom) box.scrollTop = box.scrollHeight
  }
  let typed = -Infinity
  input.oninput = () => {
    updateSend()
    const now = performance.now()
    if (!input.value.trim() || now - typed < 1500) return
    typed = now
    direct.typing()
  }
  send.onpointerdown = (e) => e.preventDefault()
  $('compose').onsubmit = (e) => {
    e.preventDefault()
    const note = input.value.trim()
    const text = pin && note ? pin + '\n' + note : pin || note
    if (!text || send.disabled) return
    input.value = ''
    if (pin) clearPin()
    const uid = uuid()
    const node = bubble({ id: room.me, text })
    sheet.latest('You', preview(text))
    node.classList.add('sending')
    node.classList.add('fresh')
    outbox.set(uid, { node })
    updateSend()
    box.querySelector(':scope > small')?.remove()
    const settle = hold()
    box.append(node)
    following = true
    jump.hidden = true
    box.scrollTop = box.scrollHeight
    settle()
    typed = -Infinity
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
  setRules(start)
  toggle(true)
  direct.sync(room.people)
  views.viewport()
  wake()
  if (copied) copyLink(copied)
  // A slow start can outlast the tap that browsers ask for. The invite button is right there.
  else if (created) openShareSheet()
}
