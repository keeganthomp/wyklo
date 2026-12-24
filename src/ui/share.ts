import type { RoomContext } from '../rooms/rooms.ts'
import type { Joined, RequestRoom, Update } from '../rooms/protocol.ts'
import { describe, fragment, pinnedLocation } from '../chart/location.ts'
import { saveChart } from './export.ts'
import { $, on, pageSetting } from './dom.ts'
import { dialog, item, modal, close, notify } from './dialogs.ts'
import { icon } from './icons.ts'
import { read, save } from '../shared/storage.ts'
import { HttpError, post } from '../shared/api.ts'
import { hashTarget, roomHash } from '../shared/hosts.ts'

const signedLink = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.\d{13}\.[\w-]{43}$/
const codeFormat = /^[\w-]{43}$/

async function send<T>(data: object): Promise<T> {
  const res = await post('/api/room', data, { timeout: 8000 })
  if (res.ok) return res.json()
  throw new HttpError(
    res.status === 429
      ? 'Too fast. Try again in a moment.'
      : res.status >= 500
        ? 'Connection interrupted'
        : await res.text(),
    res,
  )
}

export async function open(context: RoomContext, create = false) {
  const { chart } = context
  const hasRooms = !!pageSetting('locked-rooms')
  const invite = () => hashTarget(roomHash)
  const room = invite()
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
  if (room === undefined && !create) {
    const target = pinnedLocation(chart) ?? { symbol: chart.sym, frame: chart.frame }
    const url = location.origin + '/app' + fragment(target)
    modal(
      'Share chart',
      item('Copy chart link', describe(target), 'id="copyChart"', icon('link')) +
        '<div id="manualCopy" hidden><label class="field"><input id="chartURL" aria-label="Chart link" readonly></label></div>' +
        item('Save chart image', 'PNG', 'id="saveImage"', icon('download')) +
        (hasRooms
          ? item('Start room', 'Invite others to draw and chat', 'id="startRoom"', icon('share'))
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
    if (hasRooms) on('startRoom', () => open(context, true))
    return
  }
  if (!hasRooms) {
    history.replaceState(null, '', '/app')
    return notify('This server has no chart rooms.')
  }
  if (room !== undefined && !signedLink.test(room)) {
    history.replaceState(null, '', '/app')
    return notify('Invalid room link. Ask the host for a new invite.')
  }
  const needsCode = !room
  const saved = read('nickname', '')
  // A retry must reuse the same seat, especially for the host.
  const returning = room && sessionStorage.getItem('room:' + room)
  const secret = returning || crypto.randomUUID()
  let joined = false
  // Load the room chunk while guests read the prompt or type a name.
  const loadRoom = () => import('../rooms/rooms.ts')
  async function enter(name: string, form?: HTMLFormElement, hostCode?: string) {
    const data = room
      ? { op: 'join', room }
      : { op: 'create', symbol: chart.sym, frame: chart.frame, hostCode }
    const [start, { attach }] = await Promise.all([send<Joined>({ ...data, name, secret }), loadRoom()])
    const key = room || start.room
    const seatToken = start.seatToken
    if (!key || !signedLink.test(key) || !seatToken || !codeFormat.test(seatToken))
      throw Error('Invalid room credentials.')
    // Keep the seat token in memory. Only the guest invitation goes in the link.
    const request: RequestRoom = (op, params = {}) =>
      send<Update>({ ...params, room: key, secret, seatToken, op })
    if (room !== invite() || (form && (!form.isConnected || dialog.inert))) {
      if (form && !returning) request(room ? 'leave' : 'end').catch(() => {})
      return
    }
    if (form) {
      joined = true
      save('nickname', form.querySelector('input')!.value.trim())
      close()
    }
    attach(context, { key, secret, name, start, request, saveImage })
  }

  function expired(error: unknown) {
    if (!room || !(error instanceof HttpError) || error.status !== 410) return false
    sessionStorage.removeItem('room:' + room)
    history.replaceState(null, '', '/app')
    notify(error.message)
    return true
  }
  const failure = (e: unknown) =>
    e instanceof HttpError ? e.message : 'Could not connect. Check your connection.'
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
    : room
      ? ['Join chart room', 'Follow the chart and chat. The host can let you draw.', 'Join room']
      : [
          'Start room',
          'Use your host code to create a room. Guests need only the invite link. You choose who can draw.',
          icon('link') + 'Create &amp; copy link',
        ]
  modal(
    title,
    `${description ? `<p>${description}</p>` : ''}
    <form id="enterRoom">
      <label class="field" ${returning ? 'hidden' : ''}><input id="nickname" autocomplete="nickname" autocorrect="off" enterkeyhint="${needsCode ? 'next' : 'go'}" placeholder="Your name (optional)" aria-label="Your name" maxlength="24"></label>
      ${needsCode ? '<label class="field"><input type="password" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Host code" aria-label="Host code" aria-describedby="joinError" enterkeyhint="go" required></label>' : ''}
      <p id="joinError" role="alert" hidden></p>
      <button class="primary">${action}</button>
    </form>
    <p class="roomNote">24-hour room · Direct connections may reveal your IP. <a href="/privacy" target="_blank">Privacy</a></p>`,
  )
  if (!navigator.connection?.saveData) loadRoom().catch(() => {})
  const input = $('nickname')
  input.value = saved
  const error = $('joinError')
  error.hidden = !reconnectError
  error.textContent = reconnectError
  const form = $('enterRoom')
  const code = needsCode ? form.querySelector<HTMLInputElement>('input[type=password]')! : null
  const button = form.querySelector('button')!
  button.onpointerdown = (e) => e.preventDefault()
  form.onsubmit = async (event) => {
    event.preventDefault()
    if (button.disabled) return
    const hostCode = code?.value.trim()
    if (needsCode && (!hostCode || !codeFormat.test(hostCode))) {
      error.hidden = false
      error.textContent = 'Enter your 43-character host code.'
      code?.focus()
      return
    }
    if (code) {
      code.value = ''
      code.readOnly = true
    }
    error.hidden = true
    button.disabled = true
    button.textContent = room ? 'Joining…' : 'Creating…'
    input.readOnly = true
    try {
      const name = input.value.trim() || (room ? 'Guest ' + crypto.randomUUID().slice(-4) : 'Host')
      await enter(name, form, hostCode)
    } catch (e) {
      if (!form.isConnected || dialog.inert || room !== invite()) return
      if (expired(e)) return close()
      input.readOnly = button.disabled = false
      if (code) code.readOnly = false
      error.hidden = false
      error.textContent = failure(e)
      button.textContent = 'Try again'
    }
  }
  if (room)
    dialog.addEventListener(
      'close',
      () => {
        if (!joined && !chart.room && invite() === room) history.replaceState(null, '', '/app')
      },
      { once: true },
    )
}
