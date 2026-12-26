import type { RoomContext } from '../rooms/rooms.ts'
import type { Joined, RequestRoom, Update } from '../rooms/protocol.ts'
import { sample } from '../chart/drawings.ts'
import { shareChart } from '../chart/location.ts'
import { saveChart } from './export.ts'
import { $, on, pageSetting } from './dom.ts'
import { dialog, item, modal, close, notify } from './dialogs.ts'
import { icon } from './icons.ts'
import { roomDrawings, roomText } from '../shared/limits.ts'
import { read, save } from '../shared/storage.ts'
import { forgetSeat, hostSeat, tabSeat } from '../rooms/seat.ts'
import { HttpError, post } from '../shared/api.ts'
import { hasShareSheet, openShareSheet, roomLink } from '../rooms/invite.ts'
import { hashTarget, roomHash } from '../shared/hosts.ts'

const signedLink = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.\d{13}\.[\w-]{43}$/
const tokenFormat = /^[\w-]{43}$/

async function send<T>(data: object): Promise<T> {
  const res = await post('/api/room', data, { timeout: 8000 })
  if (res.ok) return res.json()
  const minutes = Math.ceil(Number(res.headers.get('retry-after')) / 60)
  throw new HttpError(
    res.status === 429
      ? minutes > 1
        ? `That’s a lot of rooms. Try again in ${minutes} minutes.`
        : 'Too fast. Try again in a moment.'
      : res.status >= 500
        ? 'Connection interrupted'
        : await res.text(),
    res,
  )
}

// Load the room chunk while people read the prompt, so entering is instant.
const loadRoom = () => import('../rooms/rooms.ts')
function preloadRoom() {
  if (!navigator.connection?.saveData) loadRoom().catch(() => {})
}
const failure = (e: unknown) =>
  e instanceof HttpError ? e.message : 'Could not connect. Check your connection.'

// Safari lets a page copy only during the tap itself, so promise the link before it exists.
function copyLater() {
  let ready!: (url: string) => void
  let cancel!: () => void
  const text = new Promise<Blob>((resolve, reject) => {
    ready = (url) => resolve(new Blob([url], { type: 'text/plain' }))
    cancel = reject
  })
  const write = async () => navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })])
  const done = write()
  // The room reports a failed copy. Without a room there is nothing to report.
  for (const outcome of [text, done]) outcome.catch(() => {})
  return { done, ready, cancel }
}

const invite = () => hashTarget(roomHash)
const hasRooms = () => !!pageSetting('locked-rooms')
function saveImage(chart: RoomContext['chart'], event: MouseEvent) {
  if (chart.hidden || !chart.drawings.length)
    return void saveChart(chart, event.currentTarget as HTMLButtonElement)
  const current = chart.room
  modal(
    'Save chart image',
    item('Chart only', 'PNG', 'id="cleanChart"', icon('download')) +
      item('Include visible drawings', 'PNG', 'id="withDrawings"', icon('download')),
  )
  for (const id of ['cleanChart', 'withDrawings'])
    on(id, (e) => {
      if (current !== chart.room) return close()
      return saveChart(chart, e.currentTarget as HTMLButtonElement, id === 'withDrawings')
    })
}

// A room starts with the drawings on screen. Hidden ones stay private, and past what one request
// may hold, so do the oldest.
function visibleLines({ hidden, drawings }: RoomContext['chart']) {
  const lines = hidden
    ? []
    : drawings.map(({ kind, points, text }) => ({ kind, points: sample(points, 1024), text }))
  while (JSON.stringify(lines).length > 50_000 || lines.length > roomDrawings.room.count) lines.shift()
  return lines
}

interface Entry {
  name: string
  // A retry must reuse the same seat, especially for the host.
  secret: string
  // The room in the address, or a new one.
  room?: string
  returning?: boolean
  // Entering from a dialog stops if that dialog has gone by the time the server answers.
  prompt?: HTMLElement
  link?: ReturnType<typeof copyLater>
}
async function enter(context: RoomContext, { name, secret, room, returning, prompt, link }: Entry) {
  const { chart } = context
  const data = room
    ? { op: 'join', room }
    : { op: 'create', symbol: chart.sym, frame: chart.frame, lines: visibleLines(chart) }
  const [start, { attach }] = await Promise.all([send<Joined>({ ...data, name, secret }), loadRoom()])
  const key = room || start.room
  const seatToken = start.seatToken
  if (!key || !signedLink.test(key) || !seatToken || !tokenFormat.test(seatToken))
    throw Error('Invalid room credentials.')
  // Keep the seat token in memory. Only the guest invitation goes in the link.
  const request: RequestRoom = (op, params = {}) =>
    send<Update>({ ...params, room: key, secret, seatToken, op })
  if (chart.room || room !== invite() || (prompt && (!prompt.isConnected || dialog.inert))) {
    if (!returning) request(room ? 'leave' : 'end').catch(() => {})
    return false
  }
  link?.ready(location.origin + roomLink(start.board.symbol, start.board.frame, key))
  if (prompt) close()
  attach(context, {
    key,
    secret,
    name,
    start,
    request,
    saveImage: (e) => saveImage(chart, e),
    copied: link?.done,
    created: !room,
  })
  return true
}

// Start a room from any button. `report` shows how it's going, and what went wrong.
export async function startRoom(
  context: RoomContext,
  button: HTMLButtonElement,
  report: (text: string, failed?: boolean) => void,
  prompt?: HTMLElement,
) {
  if (button.disabled) return
  button.disabled = true
  button.ariaBusy = 'true'
  report('Starting…')
  const link = hasShareSheet() ? undefined : copyLater()
  try {
    const name = read('nickname', '') || 'Host'
    await enter(context, { name, secret: crypto.randomUUID(), prompt, link })
  } catch (e) {
    if (!prompt || (prompt.isConnected && !dialog.inert)) report(failure(e), true)
  } finally {
    button.disabled = false
    button.ariaBusy = null
    link?.cancel()
  }
}
// The same offer wherever an invitation leads nowhere.
const startOwn = '<button id="startRoom">Start your own room</button>'
function offerRoom(context: RoomContext, error: HTMLElement) {
  const button = $('startRoom')
  on('startRoom', () => {
    // Leave the old invitation behind, or the new room would look like a visit to it.
    history.replaceState(null, '', '/app')
    void startRoom(
      context,
      button,
      (text, failed) => {
        error.hidden = !failed
        error.textContent = text
      },
      button,
    )
  })
}
function deadEnd(context: RoomContext, message: string) {
  modal('Room closed', `<p id="roomNote" role="status"></p>${startOwn}`)
  $('startRoom').className = 'primary'
  const text = $('roomNote')
  text.textContent = message
  preloadRoom()
  offerRoom(context, text)
}

export async function open(context: RoomContext) {
  const { chart } = context
  const room = invite()
  if (room === undefined) {
    const last = hasRooms() ? await hostSeat() : undefined
    const { link, note } = shareChart(chart)
    const url = location.origin + link
    const sheet = hasShareSheet()
    modal(
      'Share chart',
      (last
        ? item('Return to your room', 'You’re still the host', 'id="returnRoom"', icon('people'))
        : '') +
        (hasRooms()
          ? item('Start a room', 'Chat and draw together, live', 'id="startRoom"', icon('people'))
          : '') +
        item(sheet ? 'Send chart link' : 'Copy chart link', note, 'id="copyChart"', icon('link')) +
        '<div id="manualCopy" hidden><label class="field"><input id="chartURL" aria-label="Chart link" readonly></label></div>' +
        item('Save chart image', 'PNG', 'id="saveImage"', icon('download')),
    )
    on('copyChart', async () => {
      const field = $('chartURL') as HTMLInputElement
      if (sheet && (await openShareSheet(url))) return close()
      try {
        await navigator.clipboard.writeText(url)
      } catch {
        if (!field.isConnected || dialog.inert) return
        $('manualCopy').hidden = false
        field.value = url
        field.select()
        return
      }
      if (!field.isConnected || dialog.inert) return
      close()
      notify('Chart link copied')
    })
    on('saveImage', (e) => saveImage(chart, e))
    if (hasRooms()) {
      preloadRoom()
      const button = $('startRoom')
      const hint = button.querySelector('small')!
      on('startRoom', () =>
        startRoom(
          context,
          button,
          (text, failed) => {
            if (failed) hint.setAttribute('role', 'alert')
            hint.textContent = text
          },
          button,
        ),
      )
    }
    if (last)
      on('returnRoom', () => {
        close()
        history.replaceState(null, '', '/app' + roomHash + last.room)
        return open(context)
      })
    return
  }
  if (!hasRooms()) {
    history.replaceState(null, '', '/app')
    return notify('This server has no chart rooms.')
  }
  if (!signedLink.test(room)) {
    history.replaceState(null, '', '/app')
    return notify('Invalid room link. Ask the host for a new invite.')
  }
  const saved = read('nickname', '')
  const last = await hostSeat()
  const returning = tabSeat(room) ?? (last?.room === room ? last.secret : null)
  const secret = returning ?? crypto.randomUUID()
  let joined = false
  const seat = { room, secret, returning: !!returning }
  function expired(error: unknown): error is HttpError {
    if (!room || !(error instanceof HttpError) || error.status !== 410) return false
    forgetSeat(room)
    history.replaceState(null, '', '/app')
    return true
  }
  let reconnectError = ''
  if (returning) {
    try {
      return void (await enter(context, { ...seat, name: saved || 'Guest' }))
    } catch (e) {
      if (room !== invite()) return
      // An order in progress matters more than an old link.
      const occupied = document.querySelector('dialog[open]')
      if (expired(e)) return occupied ? notify(e.message) : deadEnd(context, e.message)
      if (occupied) return notify('Select Share to reconnect to the room.')
      reconnectError = failure(e)
    }
  }
  const [title, description, action] = returning
    ? ['Reconnect to room', '', 'Reconnect']
    : ['Join chart room', 'Chat, draw and see each other’s cursors.', 'Join room']
  modal(
    title,
    `${description ? `<p>${description}</p>` : ''}
    <form id="enterRoom">
      <label class="field" ${returning ? 'hidden' : ''}><input id="nickname" autocomplete="nickname" autocorrect="off" enterkeyhint="go" placeholder="Your name (optional)" aria-label="Your name" maxlength="${roomText.name}"></label>
      <p id="joinError" role="alert" hidden></p>
      <button class="primary">${action}</button>
    </form>
    <div id="otherRoom" hidden>${startOwn}</div>
    <p class="legal"><a href="/privacy" target="_blank">Privacy</a></p>`,
  )
  preloadRoom()
  const input = $('nickname')
  input.value = saved
  const error = $('joinError')
  error.hidden = !reconnectError
  error.textContent = reconnectError
  offerRoom(context, error)
  const form = $('enterRoom')
  const button = form.querySelector('button')!
  button.onpointerdown = (e) => e.preventDefault()
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (button.disabled) return
    error.hidden = true
    button.disabled = true
    button.ariaBusy = 'true'
    button.textContent = 'Joining…'
    input.readOnly = true
    try {
      const name = input.value.trim()
      joined = await enter(context, {
        ...seat,
        name: name || 'Guest ' + crypto.randomUUID().slice(-4),
        prompt: form,
      })
      if (joined) save('nickname', name)
    } catch (e) {
      if (!form.isConnected || dialog.inert || room !== invite()) return
      if (expired(e)) return deadEnd(context, e.message)
      // The room is full or closed to new people.
      $('otherRoom').hidden = !(e instanceof HttpError) || e.status !== 403
      input.readOnly = button.disabled = false
      error.hidden = false
      error.textContent = failure(e)
      button.ariaBusy = null
      button.textContent = 'Try again'
    }
  }
  dialog.addEventListener(
    'close',
    () => {
      if (!joined && !chart.room && invite() === room) history.replaceState(null, '', '/app')
    },
    { once: true },
  )
}
