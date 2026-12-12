import { saveChart } from './export.js'
import { $, on } from './dom.js'
import { dialog, modal, close, toast } from './dialogs.js'
import { icon } from './icons.js'
import { read, save } from './core.js'

const invite = () => location.hash.match(/^#room=([a-f0-9-]{36})$/)?.[1]

async function post(data) {
  const res = await fetch('/api/room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok)
    throw Object.assign(Error(res.status >= 500 ? 'Connection interrupted' : await res.text()), {
      status: res.status,
    })
  return res.json()
}

export async function open(context) {
  const { chart } = context
  const room = invite()
  const saved = read('nickname', '')
  const saveImage = (event) => saveChart(chart, event.currentTarget)
  async function enter(name, secret, form) {
    const data = room ? { op: 'join', room } : { op: 'create', symbol: chart.sym, frame: chart.frame }
    const [start, { attach }] = await Promise.all([
      post({ ...data, name, secret }),
      import('./rooms.js'),
    ])
    const key = room || start.room
    const request = (op, params = {}) => post({ ...params, room: key, secret, op })
    if (room !== invite() || (form && (!form.isConnected || dialog.inert))) {
      if (form) request(room ? 'leave' : 'end').catch(() => {})
      return
    }
    if (form) {
      save('nickname', form.querySelector('input').value.trim())
      close()
    }
    attach(context, { key, secret, name, start, request, saveImage })
  }

  const secret = room && sessionStorage.getItem('room:' + room)
  if (secret) {
    try {
      return await enter(saved || 'Guest', secret)
    } catch (e) {
      if (e.status === 410) {
        sessionStorage.removeItem('room:' + room)
        history.replaceState(null, '', location.pathname)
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
  if (!room) on('saveImage', saveImage)
  const input = $('nickname')
  input.value = saved
  const form = $('enterRoom')
  const button = form.querySelector('button')
  button.onpointerdown = (e) => e.preventDefault()
  form.onsubmit = async (e) => {
    e.preventDefault()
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
      $('joinError').textContent = e.message
      button.textContent = 'Try again'
    }
  }
  if (room)
    dialog.addEventListener(
      'close',
      () => {
        if (!chart.room && invite() === room) history.replaceState(null, '', location.pathname)
      },
      { once: true },
    )
}
