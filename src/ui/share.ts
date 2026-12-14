import type { RoomContext } from '../rooms/rooms.ts'
import type { Joined, RequestRoom, Update } from '../rooms/protocol.ts'
import { saveChart } from './export.ts'
import { $, on } from './dom.ts'
import { dialog, modal, close, notify } from './dialogs.ts'
import { icon } from './icons.ts'
import { read, save } from '../shared/storage.ts'

const invite = () => location.hash.match(/^#room=([a-f0-9-]{36})$/)?.[1]

async function post<T>(data: object): Promise<T> {
  const res = await fetch('/api/room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok)
    throw Object.assign(
      Error(
        res.status === 429
          ? 'Too fast. Try again in a moment.'
          : res.status >= 500
            ? 'Connection interrupted'
            : await res.text(),
      ),
      {
        retry: Math.min(60, Number(res.headers.get('retry-after')) || 1) * 1000,
        status: res.status,
      },
    )
  return res.json()
}

export async function open(context: RoomContext) {
  const { chart } = context
  const room = invite()
  const saved = read('nickname', '')
  // A retry must reuse the same seat, especially for the host.
  const returning = room && sessionStorage.getItem('room:' + room)
  const secret = returning || crypto.randomUUID()
  let joined = false
  const saveImage = (event: MouseEvent) => saveChart(chart, event.currentTarget as HTMLButtonElement)
  // Load the room chunk while guests read the prompt or type a name.
  const loadRoom = () => import('../rooms/rooms.ts')
  async function enter(name: string, form?: HTMLFormElement) {
    const data = room ? { op: 'join', room } : { op: 'create', symbol: chart.sym, frame: chart.frame }
    const [start, { attach }] = await Promise.all([post<Joined>({ ...data, name, secret }), loadRoom()])
    const key = room || start.room
    if (!key) throw Error('Invalid room link.')
    const request: RequestRoom = (op, params = {}) => post<Update>({ ...params, room: key, secret, op })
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
    if (!room || !(error instanceof Error) || !('status' in error) || error.status !== 410) return false
    sessionStorage.removeItem('room:' + room)
    history.replaceState(null, '', '/app')
    notify(error.message)
    return true
  }
  const failure = (e: unknown) =>
    e instanceof Error && 'status' in e ? e.message : 'Could not connect. Check your connection.'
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
          'Share chart',
          'Anyone with the link can join this live room and chat. You choose who can draw.',
          icon('link') + 'Create &amp; copy link',
        ]
  modal(
    title,
    `${description ? `<p>${description}</p>` : ''}
    <form id="enterRoom">
      <label class="field" ${returning ? 'hidden' : ''}><input id="nickname" autocomplete="nickname" autocorrect="off" enterkeyhint="go" placeholder="Your name (optional)" aria-label="Your name" maxlength="24"></label>
      <p id="joinError" role="alert" hidden></p>
      <button class="primary">${action}</button>
    </form>
    <p class="roomNote">24-hour room · Direct connections may reveal your IP.</p>
    ${room ? '' : `<button id="saveImage" aria-label="Save chart image">${icon('download')}Save chart image<small>PNG</small></button>`}`,
  )
  if (!navigator.connection?.saveData) loadRoom().catch(() => {})
  if (!room) on('saveImage', saveImage)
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
    button.disabled = true
    button.textContent = room ? 'Joining…' : 'Creating…'
    input.readOnly = true
    if (!room) $('saveImage').disabled = true
    try {
      const name = input.value.trim() || (room ? 'Guest ' + crypto.randomUUID().slice(-4) : 'Host')
      await enter(name, form)
    } catch (e) {
      if (!form.isConnected || dialog.inert || room !== invite()) return
      if (expired(e)) return close()
      input.readOnly = button.disabled = false
      if (!room) $('saveImage').disabled = false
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
