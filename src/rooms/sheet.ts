import { clamp } from '../shared/format.ts'
import { $, on, phoneQuery, setText } from '../ui/dom.ts'

type Size = 'peek' | 'half' | 'full'
const sizes = ['peek', 'half', 'full'] as const

// Project a short flick. Long drags can cross both stops in one gesture.
export function snapSize(size: Size, distance: number, speed: number, screen: number) {
  const projected = distance + clamp(speed, -1.5, 1.5) * 130
  if (Math.abs(projected) < 44) return size
  const steps = Math.abs(projected) > screen * 0.42 ? 2 : 1
  return sizes[clamp(sizes.indexOf(size) + Math.sign(projected) * steps, 0, 2)]
}

export function roomSheet(panel: HTMLElement, signal: AbortSignal) {
  const mobile = matchMedia(phoneQuery)
  const options = $('roomOptions')
  const grip = $('roomGrip')
  const resize = $('resizeRoom')
  let size: Size = 'peek'
  function details(open: boolean) {
    options.hidden = !open
    $('roomDetails').setAttribute('aria-expanded', String(open))
  }
  function setSize(next: Size) {
    size = next
    if (size === 'peek') details(false)
    panel.dataset.size = size
    resize.setAttribute('aria-label', size === 'full' ? 'Minimize chat' : 'Expand chat')
    grip.setAttribute('aria-label', size === 'peek' ? 'Open conversation' : 'Collapse conversation')
  }
  setSize('peek')
  on('roomDetails', () => details(options.hidden !== false))
  on('resizeRoom', () => setSize(size === 'full' ? 'peek' : 'full'))
  on('roomLatest', () => setSize('half'))
  let drag:
    { id: number; start: number; height: number; time: number; y: number; speed: number } | undefined
  let moved = false
  function cancel() {
    if (!drag) return
    drag = undefined
    panel.style.height = ''
    panel.style.transition = ''
  }
  grip.onclick = (event) => {
    if (moved && event.detail) return
    if (!options.hidden) return details(false)
    setSize(size === 'half' ? 'peek' : 'half')
  }
  grip.onpointerdown = (e) => {
    if (e.button || !e.isPrimary || !mobile.matches) return
    moved = false
    grip.setPointerCapture(e.pointerId)
    drag = {
      id: e.pointerId,
      start: e.clientY,
      height: panel.getBoundingClientRect().height,
      time: e.timeStamp,
      y: e.clientY,
      speed: 0,
    }
  }
  grip.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return
    const distance = drag.start - e.clientY
    if (!moved && Math.abs(distance) < 5) return
    moved = true
    const dt = e.timeStamp - drag.time
    if (dt > 0) drag.speed = (drag.speed * 24 + drag.y - e.clientY) / (dt + 24)
    drag.y = e.clientY
    drag.time = e.timeStamp
    panel.style.transition = 'none'
    panel.style.height = Math.max(156, drag.height + distance) + 'px'
  }
  grip.onpointerup = (e) => {
    if (!drag || drag.id !== e.pointerId) return
    if (moved)
      setSize(
        snapSize(
          size,
          drag.start - e.clientY,
          e.timeStamp - drag.time > 80 ? 0 : drag.speed,
          innerHeight,
        ),
      )
    cancel()
  }
  grip.onpointercancel = grip.onlostpointercapture = cancel
  window.addEventListener('resize', cancel, { signal })
  return {
    details,
    close() {
      cancel()
      details(false)
    },
    back() {
      if (options.hidden) return false
      details(false)
      return true
    },
    peek() {
      if (mobile.matches) setSize('peek')
    },
    conversation() {
      details(false)
      if (size === 'peek') setSize('half')
    },
    latest(author: string, text: string) {
      setText($('latestAuthor'), author)
      setText($('latestText'), text)
    },
  }
}
