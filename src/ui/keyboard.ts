import { reducedMotion } from '../shared/motion.ts'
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

const slides = new WeakMap<HTMLElement, Animation>()
let fitted = ''
// Close to the keyboard's own motion, so the two travel together.
const rise = { duration: 300, easing: 'cubic-bezier(0.3, 0.8, 0.3, 1)' }
const fall = { duration: 250, easing: 'cubic-bezier(0.5, 1, 0.1, 1)' }

function fitKeyboard() {
  const viewport = window.visualViewport
  const field = fieldOf(document.activeElement)
  const fit =
    field && viewport
      ? keyboardFit(document.documentElement.clientHeight, viewport.height, viewport.offsetTop)
      : undefined
  // iOS repeats itself while the keyboard moves. Only a real change restarts the slide.
  const same = fitted === (fitted = JSON.stringify(fit ?? ''))
  for (const panel of document.querySelectorAll<HTMLElement>(panels)) {
    if (fit && field && panel.contains(field)) {
      if (same && panel.classList.contains('typing')) continue
      slide(
        panel,
        rise,
        () => {
          for (const [name, size] of Object.entries(fit))
            panel.style.setProperty('--' + name, size + 'px')
          panel.classList.add('typing')
        },
        field,
      )
    } else if (panel.classList.contains('typing'))
      slide(panel, fall, () => panel.classList.remove('typing'))
  }
}

// Start from where the panel is on screen, even mid-slide or when its height changes at once.
// iOS draws the caret itself, so it would trail behind. Hide it on the way, then set the
// selection again so it is drawn inside the field.
async function slide(panel: HTMLElement, timing: typeof rise, change: () => void, field?: Field) {
  const from = panel.getBoundingClientRect().top
  slides.get(panel)?.cancel()
  // The chat's height changes on the way, at the same pace.
  panel.style.setProperty('--slide-in', `${timing.duration}ms ${timing.easing}`)
  change()
  const distance = from - panel.getBoundingClientRect().top
  if (distance && !reducedMotion()) {
    // Safari can paint once before the slide starts. The fill holds the panel in place until then.
    const motion = panel.animate(
      { translate: [`0 ${distance}px`, '0 0'] },
      { ...timing, composite: 'add', fill: 'backwards' },
    )
    slides.set(panel, motion)
    panel.classList.add('sliding')
    await motion.finished.catch(() => {})
    if (slides.get(panel) !== motion) return
  }
  slides.delete(panel)
  panel.classList.remove('sliding')
  panel.style.removeProperty('--slide-in')
  if (distance && field && document.activeElement === field)
    field.setSelectionRange(field.selectionStart, field.selectionEnd)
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
