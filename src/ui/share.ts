import type { RoomContext } from '../rooms/rooms.ts'
import type { Joined, RequestRoom, Update } from '../rooms/protocol.ts'
import { describe, fragment, pinnedLocation } from '../chart/location.ts'
import { saveChart } from './export.ts'
import { $, on, pageSetting } from './dom.ts'
import { dialog, item, modal, close, notify } from './dialogs.ts'
import { icon } from './icons.ts'
import { roomText, roomTime } from '../shared/limits.ts'
import { read, save } from '../shared/storage.ts'
import { HttpError, post } from '../shared/api.ts'
import { roomLink } from '../rooms/invite.ts'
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
const roomNote = `<p class="roomNote">Rooms last ${roomTime.hours} hours and can reveal your IP. <a href="/privacy" target="_blank">Privacy</a></p>`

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

export async function open(context: RoomContext) {
  const { chart } = context
  const hasRooms = !!pageSetting('locked-rooms')
  const invite = () => hashTarget(roomHash)
  const room = invite()
  const saved = read('nickname', '')
  // A retry must reuse the same seat, especially for the host.
  const returning = room && sessionStorage.getItem('room:' + room)
  const secret = returning || crypto.randomUUID()
  let joined = false
  // Entering from a dialog stops if that dialog has gone by the time the server answers.
  async function enter(name: string, from?: HTMLElement, link?: ReturnType<typeof copyLater>) {
    const data = room ? { op: 'join', room } : { op: 'create', symbol: chart.sym, frame: chart.frame }
    const [start, { attach }] = await Promise.all([send<Joined>({ ...data, name, secret }), loadRoom()])
    const key = room || start.room
    const seatToken = start.seatToken
    if (!key || !signedLink.test(key) || !seatToken || !tokenFormat.test(seatToken))
      throw Error('Invalid room credentials.')
    // Keep the seat token in memory. Only the guest invitation goes in the link.
    const request: RequestRoom = (op, params = {}) =>
      send<Update>({ ...params, room: key, secret, seatToken, op })
    if (room !== invite() || (from && (!from.isConnected || dialog.inert))) {
      if (from && !returning) request(room ? 'leave' : 'end').catch(() => {})
      return
    }
    link?.ready(location.origin + roomLink(start.board.symbol, start.board.frame, key))
    if (from) {
      joined = true
      close()
    }
    attach(context, { key, secret, name, start, request, saveImage, copied: link?.done })
  }

  async function startRoom() {
    const button = $('startRoom') as HTMLButtonElement
    const hint = button.querySelector('small')!
    if (button.disabled) return
    button.disabled = true
    hint.textContent = 'Starting…'
    const link = copyLater()
    try {
      await enter(saved || 'Host', button, link)
    } catch (e) {
      if (!button.isConnected || dialog.inert) return
      button.disabled = false
      hint.setAttribute('role', 'alert')
      hint.textContent = failure(e)
    } finally {
      link.cancel()
    }
  }

  function saveImage(event: MouseEvent) {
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
  if (room === undefined) {
    const target = pinnedLocation(chart) ?? { symbol: chart.sym, frame: chart.frame }
    const url = location.origin + '/app' + fragment(target)
    modal(
      'Share chart',
      item('Copy chart link', describe(target), 'id="copyChart"', icon('link')) +
        '<div id="manualCopy" hidden><label class="field"><input id="chartURL" aria-label="Chart link" readonly></label></div>' +
        item('Save chart image', 'PNG', 'id="saveImage"', icon('download')) +
        (hasRooms
          ? item(
              'Start room',
              'Copies a link to chat and draw together',
              'id="startRoom"',
              icon('people'),
            ) + roomNote
          : ''),
    )
    on('copyChart', async () => {
      const field = $('chartURL') as HTMLInputElement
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
    on('saveImage', saveImage)
    if (hasRooms) {
      preloadRoom()
      on('startRoom', startRoom)
    }
    return
  }
  if (!hasRooms) {
    history.replaceState(null, '', '/app')
    return notify('This server has no chart rooms.')
  }
  if (!signedLink.test(room)) {
    history.replaceState(null, '', '/app')
    return notify('Invalid room link. Ask the host for a new invite.')
  }
  function expired(error: unknown) {
    if (!room || !(error instanceof HttpError) || error.status !== 410) return false
    sessionStorage.removeItem('room:' + room)
    history.replaceState(null, '', '/app')
    notify(error.message)
    return true
  }
  let reconnectError = ''
  if (returning) {
    try {
      return await enter(saved || 'Guest')
    } catch (e) {
      if (room !== invite() || expired(e)) return
      if (document.querySelector('dialog[open]')) return notify('Select Share to reconnect to the room.')
      reconnectError = failure(e)
    }
  }
  const [title, description, action] = returning
    ? ['Reconnect to room', '', 'Reconnect']
    : ['Join chart room', 'Follow the chart and chat. The host can let you draw.', 'Join room']
  modal(
    title,
    `${description ? `<p>${description}</p>` : ''}
    <form id="enterRoom">
      <label class="field" ${returning ? 'hidden' : ''}><input id="nickname" autocomplete="nickname" autocorrect="off" enterkeyhint="go" placeholder="Your name (optional)" aria-label="Your name" maxlength="${roomText.name}"></label>
      <p id="joinError" role="alert" hidden></p>
      <button class="primary">${action}</button>
    </form>
    ${roomNote}`,
  )
  preloadRoom()
  const input = $('nickname')
  input.value = saved
  const error = $('joinError')
  error.hidden = !reconnectError
  error.textContent = reconnectError
  const form = $('enterRoom')
  const button = form.querySelector('button')!
  button.onpointerdown = (e) => e.preventDefault()
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (button.disabled) return
    error.hidden = true
    button.disabled = true
    button.textContent = 'Joining…'
    input.readOnly = true
    try {
      const name = input.value.trim()
      await enter(name || 'Guest ' + crypto.randomUUID().slice(-4), form)
      if (joined) save('nickname', name)
    } catch (e) {
      if (!form.isConnected || dialog.inert || room !== invite()) return
      if (expired(e)) return close()
      input.readOnly = button.disabled = false
      error.hidden = false
      error.textContent = failure(e)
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
