import { ease, reducedMotion } from '../shared/motion.ts'
import { $, on, html, phoneQuery, rows } from './dom.ts'
import { icon } from './icons.ts'
import { sheetDrag } from './sheet.ts'
import { changeDock } from './dock.ts'

export const mobileSheetQuery = phoneQuery + ', (max-height: 540px) and (pointer: coarse)'
const swipe = sheetDrag(mobileSheetQuery, dismiss)
window.addEventListener('resize', () => swipe.cancel())
window.addEventListener('blur', () => swipe.cancel())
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
export function notify(msg: string, ms = 2600) {
  const notice = $('toast')
  clearTimeout(toastTimer)
  notice.textContent = msg
  // Showing it again lifts it over a dialog that opened since.
  notice.hidePopover?.()
  notice.showPopover?.()
  notice.classList.add('visible')
  toastTimer = setTimeout(() => {
    notice.classList.remove('visible')
    toastTimer = setTimeout(() => notice.hidePopover?.(), 200)
  }, ms)
}
// On a phone everything rises from the bottom and swipes away. Separate native dialogs keep
// a confirmation or picker above its originating sheet with focus intact.
type ContentSheet = 'menu' | 'portfolio' | 'orders' | 'wallet' | 'alert' | 'instant'
const closing = new WeakMap<HTMLDialogElement, { sheet?: string; view?: string }>()
export function showPanel(panel: HTMLDialogElement, sheet?: 'watchlist' | 'trade' | ContentSheet) {
  swipe.cancel()
  // A prompt may reuse this dialog mid-exit. A refresh of the same view should
  // still finish closing, but the old animation must never close a new prompt.
  const exit = closing.get(panel)
  if (exit && (exit.sheet !== sheet || exit.view !== panel.dataset.view)) {
    closing.delete(panel)
    panel.inert = false
  }
  if (sheet) panel.dataset.sheet = sheet
  else delete panel.dataset.sheet
  if (panel.open) return
  if (panel === tradePanel) changeDock(panel, () => panel.showModal())
  else panel.showModal()
  panel.scrollTop = 0
  if (panel === dialog) $('close').blur()
}
let orderResize: Animation | undefined
export function modal(title: string, contents: string, sheet: ContentSheet = 'menu') {
  const view = title.toLowerCase().split(' ')[0]
  // The list, price editor and cancellation prompt share a single sheet, and so do the steps to a wallet.
  // Resize only on navigation or when a wait ends, never on quote updates or a list refresh.
  const resize =
    (sheet === 'orders' || sheet === 'portfolio') &&
    dialog.open &&
    !dialog.inert &&
    dialog.dataset.sheet === sheet &&
    (dialog.dataset.view !== view || !!$('content').querySelector('[aria-busy="true"]')) &&
    !reducedMotion()
  const height = resize ? dialog.offsetHeight : 0
  orderResize?.cancel()
  dialog.dataset.view = view
  $('title').textContent = title
  html('content', contents)
  showPanel(dialog, sheet)
  $('content').scrollTop = 0
  if (height) {
    orderResize = dialog.animate([{ height: height + 'px' }, { height: dialog.offsetHeight + 'px' }], {
      duration: 180,
      easing: ease,
    })
  }
}
// Keep the native modal in the top layer until the slide finishes, including on Safari.
// A swipe passes its own timing as --coast. Every other way out clears it.
export async function dismiss(panel: HTMLDialogElement, coast = '') {
  if (!panel.open || panel.inert) return
  swipe.cancel(panel)
  panel.style.setProperty('--coast', coast)
  if (panel === tradePanel) changeDock(panel, () => (panel.inert = true))
  else panel.inert = true
  const animations = panel.getAnimations()
  if (animations.length) {
    const exit = { sheet: panel.dataset.sheet, view: panel.dataset.view }
    closing.set(panel, exit)
    await Promise.allSettled(animations.map((animation) => animation.finished))
    if (closing.get(panel) !== exit) return
    closing.delete(panel)
  }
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
  sheet?: ContentSheet,
) {
  modal(
    title,
    rows(options, ([k, label, hint, checked, disabled]) => {
      const control =
        switches && checked !== undefined ? `role="switch" aria-checked="${!disabled && checked}"` : ''
      const mark = control ? '<span class="toggle"></span>' : checked ? icon('check') : ''
      return item(label, hint, `data-id="${k}" ${control} ${disabled ? 'disabled' : ''}`, mark)
    }),
    sheet,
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
  sheet?: ContentSheet,
) {
  choice(
    title,
    [
      ['keep', keep],
      ['confirm', action],
    ],
    (key) => decide(key === 'confirm'),
    false,
    sheet,
  )
}

export const tradePanel = $('tradePanel')
export const watchPanel = $('watchPanel')
function onBackdrop(panel: HTMLDialogElement, event: MouseEvent) {
  if (event.target !== panel) return false
  const { left, right, top, bottom } = panel.getBoundingClientRect()
  const { clientX: x, clientY: y } = event
  return x < left || x > right || y < top || y > bottom
}
for (const panel of [dialog, tradePanel, watchPanel, $('paperDetails')]) {
  const button = panel.querySelector<HTMLElement>('.dismiss')
  if (button) button.onclick = () => dismiss(panel)
  panel.oncancel = (event) => {
    event.preventDefault()
    dismiss(panel)
  }
  // The keyboard can move a dialog between pointerdown and click.
  let startedOutside = false
  panel.onpointerdown = (event) => {
    startedOutside = event.isPrimary && onBackdrop(panel, event)
    swipe.start(panel, event)
  }
  panel.onpointermove = swipe.move
  panel.onpointerup = swipe.end
  panel.onlostpointercapture = (event) => {
    if (event.target === panel) swipe.cancel(panel, event.pointerId)
  }
  panel.onpointercancel = (event) => {
    startedOutside = false
    swipe.cancel(panel, event.pointerId)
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
  const typing = document.activeElement?.matches('input, textarea') && target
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
