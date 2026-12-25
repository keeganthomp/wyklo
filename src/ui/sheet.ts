import { moveY } from './dom.ts'

// A native dialog can cover another one. Only a single header owns a drag,
// and opening a picker or changing the sheet always disarms the old gesture.
export function sheetDrag(query: string, dismiss: (panel: HTMLDialogElement, coast: string) => void) {
  let media: MediaQueryList | undefined
  let frame: number | undefined
  let drag:
    | {
        panel: HTMLDialogElement
        pointer: number
        x: number
        y: number
        height: number
        offset: number
        last: number
        time: number
        velocity: number
        moving: boolean
      }
    | undefined

  function cancel(panel?: HTMLDialogElement, pointer?: number) {
    const d = drag
    if (!d || (panel && panel !== d.panel) || (pointer !== undefined && pointer !== d.pointer)) return
    drag = undefined
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    if (d.moving) {
      d.panel.style.transform = ''
      d.panel.style.transition = ''
    }
    if (d.panel.hasPointerCapture(d.pointer)) d.panel.releasePointerCapture(d.pointer)
  }

  function start(panel: HTMLDialogElement, e: PointerEvent) {
    if (drag) return cancel()
    if (!e.isPrimary || e.button !== 0 || !panel.dataset.sheet || !panel.open || panel.inert) return
    const target = e.target as Element
    if (
      !target.closest('.sectionhead') ||
      target.closest('button, input, a, label, select, textarea, [contenteditable]')
    )
      return
    media ??= matchMedia(query)
    if (!media.matches) return

    // Read geometry once, including any unfinished snap-back, before writing styles.
    const { top, height } = panel.getBoundingClientRect()
    if (!height) return
    panel.setPointerCapture(e.pointerId)
    e.preventDefault()
    drag = {
      panel,
      pointer: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      height,
      offset: Math.max(0, top - panel.offsetTop),
      last: e.clientY,
      time: e.timeStamp,
      velocity: 0,
      moving: false,
    }
  }

  function paint() {
    frame = undefined
    if (!drag) return
    const y = Math.max(0, drag.offset + drag.last - drag.y)
    moveY(drag.panel, y)
  }

  function move(e: PointerEvent, ending = false) {
    const d = drag
    if (!d || d.pointer !== e.pointerId) return
    const dx = Math.abs(e.clientX - d.x)
    const dy = e.clientY - d.y
    if (!d.moving) {
      if (dx < 6 && Math.abs(dy) < 6) return
      if (dy <= dx) return cancel()
      d.moving = true
      d.panel.style.transition = 'none'
    }
    // Low-pass velocity in CSS px/ms. A pause kills momentum, including at release.
    const dt = e.timeStamp - d.time
    if (dt > 0) {
      d.velocity = dt > 80 ? 0 : (d.velocity * 20 + e.clientY - d.last) / (20 + dt)
      d.time = e.timeStamp
    }
    d.last = e.clientY
    if (!ending && frame === undefined) frame = requestAnimationFrame(paint)
  }

  // Carry on at the speed of the finger, and never slower than the close button.
  // The floor leaves the backdrop time to fade when little of the sheet is left.
  function coast(d: { height: number; offset: number; velocity: number }, distance: number) {
    const left = Math.max(0, d.height - d.offset - distance)
    const time = left / Math.max(d.velocity, 0.1)
    return `clamp(60ms, ${time.toFixed(1)}ms, ${(left / d.height).toFixed(3)} * var(--slide-time)) linear`
  }

  function end(e: PointerEvent) {
    const d = drag
    if (!d || d.pointer !== e.pointerId) return
    move(e, true)
    cancel()
    // Project a short coast. A quick flick can dismiss a tall sheet. Reversing
    // direction before release can recover it. Never close on a tap or jitter.
    const distance = e.clientY - d.y
    if (
      d.moving &&
      distance >= 28 &&
      distance + d.velocity * 160 >= Math.max(72, d.height * 0.3) &&
      d.panel.open &&
      !d.panel.inert &&
      d.panel.dataset.sheet &&
      media?.matches
    )
      dismiss(d.panel, coast(d, distance))
  }

  return { start, move, end, cancel }
}
