import type { RoomContext } from '../rooms/rooms.ts'
import type { Joined, RequestRoom, Update } from '../rooms/protocol.ts'
import { saveChart } from './export.ts'
import { $, on } from './dom.ts'
import { dialog, modal, close, toast } from './dialogs.ts'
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
  const saveImage = (event: MouseEvent) => saveChart(chart, event.currentTarget as HTMLButtonElement)
  // Load the room chunk while guests read the prompt or type a name.
  const loadRoom = () => import('../rooms/rooms.ts')
  async function enter(name: string, secret: string, form?: HTMLFormElement) {
    const data = room ? { op: 'join', room } : { op: 'create', symbol: chart.sym, frame: chart.frame }
    const [start, { attach }] = await Promise.all([post<Joined>({ ...data, name, secret }), loadRoom()])
    const key = room || start.room
    if (!key) throw Error('Invalid room link.')
    const request: RequestRoom = (op, params = {}) => post<Update>({ ...params, room: key, secret, op })
    if (room !== invite() || (form && (!form.isConnected || dialog.inert))) {
      if (form) request(room ? 'leave' : 'end').catch(() => {})
      return
    }
    if (form) {
      save('nickname', form.querySelector('input')!.value.trim())
      close()
    }
    attach(context, { key, secret, name, start, request, saveImage })
  }

  const secret = room && sessionStorage.getItem('room:' + room)
  if (secret) {
    try {
      return await enter(saved || 'Guest', secret)
    } catch (e) {
      if (e instanceof Error && 'status' in e && e.status === 410) {
        sessionStorage.removeItem('room:' + room)
        history.replaceState(null, '', '/app')
        return toast(e.message)
      }
    }
  }
  modal(
    room ? 'Join chart room' : 'Share chart',
    `<p>${room ? 'Follow the chart and chat. The host can let you draw.' : 'Anyone with the link can join this live room and chat. You choose who can draw.'}</p>
    <form id="enterRoom">
      <label class="field"><input id="nickname" autocomplete="nickname" autocorrect="off" enterkeyhint="go" placeholder="Your name (optional)" aria-label="Your name" maxlength="24"></label>
      <p id="joinError" role="alert" hidden></p>
      <button class="primary">${room ? 'Join room' : icon('link') + 'Create &amp; copy link'}</button>
    </form>
    <p class="roomNote">24-hour room · Direct connections may reveal your IP.</p>
    ${room ? '' : `<button id="saveImage" aria-label="Save chart image">${icon('download')}Save chart image<small>PNG</small></button>`}`,
  )
  if (!navigator.connection?.saveData) loadRoom().catch(() => {})
  if (!room) on('saveImage', saveImage)
  const input = $('nickname')
  input.value = saved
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
      await enter(name, crypto.randomUUID(), form)
    } catch (e) {
      if (!form.isConnected) return
      input.readOnly = button.disabled = false
      if (!room) $('saveImage').disabled = false
      $('joinError').hidden = false
      $('joinError').textContent = e instanceof Error ? e.message : 'Room unavailable.'
      button.textContent = 'Try again'
    }
  }
  if (room)
    dialog.addEventListener(
      'close',
      () => {
        if (!chart.room && invite() === room) history.replaceState(null, '', '/app')
      },
      { once: true },
    )
}
