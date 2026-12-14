import { $, on, html, rows } from './dom.ts'
import { icon } from './icons.ts'

export const mobileSheetQuery = '(max-width: 800px), (max-height: 540px) and (pointer: coarse)'
export const dialog = $('dialog')
let toastTimer: ReturnType<typeof setTimeout>
export function toast(msg: string) {
  if (tradePanel.open && !tradePanel.inert && !dialog.open) {
    $('orderError').hidden = false
    $('orderError').textContent = msg
    return
  }
  notify(msg)
}
// An alert can arrive over a native dialog. Keep non-error notices out of
// the order form, where a new row would shift the keypad.
export function notify(msg: string) {
  const notice = $('toast')
  clearTimeout(toastTimer)
  notice.textContent = msg
  notice.showPopover?.()
  notice.classList.add('visible')
  toastTimer = setTimeout(() => {
    notice.classList.remove('visible')
    toastTimer = setTimeout(() => notice.hidePopover?.(), 200)
  }, 2600)
}
// Every bottom tab uses the same presentation. Separate native dialogs keep
// a confirmation or picker above its originating sheet with focus intact.
export function showPanel(panel: HTMLDialogElement, sheet?: 'watchlist' | 'trade' | 'portfolio') {
  if (sheet) panel.dataset.sheet = sheet
  else delete panel.dataset.sheet
  if (panel.open) return
  panel.showModal()
  panel.scrollTop = 0
  if (panel === dialog) $('close').blur()
}
export function modal(title: string, contents: string, sheet?: 'portfolio') {
  dialog.dataset.view = title.toLowerCase().split(' ')[0]
  $('title').textContent = title
  html('content', contents)
  showPanel(dialog, sheet)
  $('content').scrollTop = 0
}
// Keep the native modal in the top layer until the slide finishes, including on Safari.
export async function dismiss(panel: HTMLDialogElement) {
  if (!panel.open || panel.inert) return
  panel.inert = true
  const motion = panel.getAnimations()
  if (motion.length) await Promise.allSettled(motion.map((animation) => animation.finished))
  panel.close()
  panel.inert = false
}
export function close() {
  dismiss(dialog)
}
on('close', close)
dialog.onclose = () => {
  if (!dialog.open) html('content', '')
}
export function item(label: string, caption: string | undefined, attributes: string, right = '') {
  const hint = caption ? `<small>${caption}</small>` : ''
  return `<button class="lineitem" ${attributes}><span class="spacer">${label}${hint}</span>${right}</button>`
}
export function choice<K extends string>(
  title: string,
  options: readonly (readonly [K, string, string?, boolean?, boolean?])[],
  select: (key: K) => void,
  switches = false,
) {
  modal(
    title,
    rows(options, ([k, label, hint, checked, disabled]) => {
      const control =
        switches && checked !== undefined ? `role="switch" aria-checked="${!disabled && checked}"` : ''
      const mark = control ? '<span class="toggle"></span>' : checked ? icon('check') : ''
      return item(label, hint, `data-id="${k}" ${control} ${disabled ? 'disabled' : ''}`, mark)
    }),
  )
  for (const b of $('content').querySelectorAll<HTMLButtonElement>('button[data-id]'))
    b.onclick = () => {
      if (b.hasAttribute('aria-checked'))
        b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true'))
      select(b.dataset.id as K)
    }
}
export function confirmAction(
  title: string,
  keep: string,
  action: string,
  decide: (confirmed: boolean) => void,
) {
  choice(
    title,
    [
      ['keep', keep],
      ['confirm', action],
    ],
    (key) => decide(key === 'confirm'),
  )
}

export const tradePanel = $('tradePanel'),
  watchPanel = $('watchPanel')
function onBackdrop(panel: HTMLDialogElement, event: MouseEvent) {
  if (event.target !== panel) return false
  const { left, right, top, bottom } = panel.getBoundingClientRect()
  const { clientX: x, clientY: y } = event
  return x < left || x > right || y < top || y > bottom
}
for (const panel of [dialog, tradePanel, watchPanel]) {
  const button = panel.querySelector<HTMLElement>('.dismiss')
  if (button) button.onclick = () => dismiss(panel)
  panel.oncancel = (event) => {
    event.preventDefault()
    dismiss(panel)
  }
  // The keyboard can move a dialog between pointerdown and click.
  let startedOutside = false
  panel.onpointerdown = (event) => {
    startedOutside = onBackdrop(panel, event)
  }
  panel.onpointercancel = () => {
    startedOutside = false
  }
  panel.onclick = (event) => {
    if (startedOutside && onBackdrop(panel, event)) dismiss(panel)
    startedOutside = false
  }
}

// The iOS keyboard can shrink and pan the visible area without resizing the page.
const viewport = window.visualViewport
function fitKeyboard() {
  const target = document.activeElement?.closest('#dialog, #roomPanel')
  const typing = document.activeElement?.matches('input') && target
  for (const panel of [dialog, $('roomPanel')]) {
    if (!panel) continue
    const active = typing === panel && viewport && viewport.height < innerHeight - 85
    panel.classList.toggle('typing', !!active)
    if (active) {
      panel.style.setProperty('--visible', viewport.height + 'px')
      panel.style.setProperty('--pan', viewport.offsetTop + 'px')
    }
  }
}
viewport?.addEventListener('resize', fitKeyboard)
viewport?.addEventListener('scroll', fitKeyboard)
document.addEventListener('focusin', fitKeyboard)
document.addEventListener('focusout', fitKeyboard)
