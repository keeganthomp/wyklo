import { hasKeyboard } from './dom.ts'

// The keyboard covers the page without resizing it, and iOS may pan the page as well.
// Compare with the page's own height: iOS shrinks innerHeight along with the visible area.
export function keyboardFit(page: number, visible: number, pan: number) {
  // Browser bars take less than this.
  if (visible > page - 85) return
  return { visible, pan, covered: Math.max(0, page - visible - pan) }
}

type Field = HTMLInputElement | HTMLTextAreaElement
const panels = '#dialog, #roomPanel'
const fieldOf = (target: Element | null) => target?.closest<Field>('input, textarea')

function fitKeyboard() {
  const viewport = window.visualViewport
  const field = fieldOf(document.activeElement)
  const fit =
    field && viewport
      ? keyboardFit(document.documentElement.clientHeight, viewport.height, viewport.offsetTop)
      : undefined
  for (const panel of document.querySelectorAll<HTMLElement>(panels)) {
    if (!fit || !field || !panel.contains(field)) {
      panel.classList.remove('typing', 'sliding')
      continue
    }
    for (const [name, size] of Object.entries(fit)) panel.style.setProperty('--' + name, size + 'px')
    panel.classList.add('typing')
    followCaret(panel, field)
  }
}

// iOS draws the caret itself, so it trails a panel that slides. Hide it on the way,
// then set the selection again so it is drawn inside the field.
async function followCaret(panel: HTMLElement, field: Field) {
  const moves = panel.getAnimations()
  if (!moves.length) return
  panel.classList.add('sliding')
  await Promise.allSettled(moves.map((move) => move.finished))
  if (panel.getAnimations().length) return
  panel.classList.remove('sliding')
  if (document.activeElement === field) field.setSelectionRange(field.selectionStart, field.selectionEnd)
}

// Left alone, iOS scrolls the whole page to a tapped field before the panel can move.
function focusInPlace(event: MouseEvent) {
  const target = event.target as Element
  const field = fieldOf(target)
  if (!field || field.readOnly || field === document.activeElement || !field.closest(panels)) return
  if (hasKeyboard()) return
  event.preventDefault()
  field.focus({ preventScroll: true })
  field.setSelectionRange(field.value.length, field.value.length)
}

export function followKeyboard() {
  window.visualViewport?.addEventListener('resize', fitKeyboard)
  window.visualViewport?.addEventListener('scroll', fitKeyboard)
  document.addEventListener('focusin', fitKeyboard)
  document.addEventListener('focusout', fitKeyboard)
  document.addEventListener('mousedown', focusInPlace)
}
