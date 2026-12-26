import { priceNote, type Ticker } from '../market/assets.ts'
import { icon } from './icons.ts'

type InputId =
  | 'newLimit'
  | 'amount'
  | 'limit'
  | 'filter'
  | 'annotation'
  | 'message'
  | 'nickname'
  | 'target'
  | 'shareURL'
type ButtonId =
  | 't-undo'
  | 't-redo'
  | 'applyLimit'
  | 'submit'
  | 'balance'
  | 'amountInfo'
  | 'share'
  | 'newRoom'
  | 'sharedRoom'
  | 'startRoom'
  | 'saveImage'
  | 'imageAction'
  | 'roomImage'
  | 'proceedsAlert'
  | 'mode'
type ElementFor<K> = K extends InputId
  ? HTMLInputElement
  : K extends ButtonId
    ? HTMLButtonElement
    : K extends 'tradePanel' | 'paperDetails' | 'watchPanel' | 'dialog'
      ? HTMLDialogElement
      : K extends 'enterRoom' | 'compose' | 'feedbackForm'
        ? HTMLFormElement
        : K extends 'feedbackText'
          ? HTMLTextAreaElement
          : K extends 'base' | 'overlay'
            ? HTMLCanvasElement
            : K extends 'chartPreview'
              ? HTMLImageElement
              : HTMLElement

// The narrow layout in style.css.
export const phoneQuery = '(max-width: 800px)'
// Focusing a field here raises no on-screen keyboard.
export const hasKeyboard = () => !matchMedia('(pointer: coarse)').matches
export const touchQuery = phoneQuery + ', (pointer: coarse)'
// What the server says about this deployment. See server/http.ts.
export const pageSetting = (name: 'paper-only' | 'locked-rooms' | 'alerts-key' | 'feedback') =>
  globalThis.document?.querySelector<HTMLMetaElement>(`meta[name="wyklo-${name}"]`)?.content
export const paperOnly = !!pageSetting('paper-only')
export const noteFor = (symbol: Ticker) => priceNote(symbol, !paperOnly)
export const $ = <K extends string>(id: K) => document.getElementById(id) as ElementFor<K>
export const on = (id: string, fn: (event: MouseEvent) => void) => ($(id).onclick = fn)
export const html = (id: string, markup: string) => ($(id).innerHTML = markup)
export function moveY(el: HTMLElement, y: number) {
  el.style.transform = `translate3d(0,${y}px,0)`
}
export function setText(el: Element, text: string) {
  if (el.textContent === text) return
  el.textContent = text
}
export function active(el: Element, v: boolean) {
  el.classList.toggle('active', v)
  if (el.getAttribute('aria-pressed') !== String(v)) el.setAttribute('aria-pressed', String(v))
}
export const rows = <T>(list: readonly T[], render: (item: T, index: number) => string) =>
  list.map(render).join('')
export function dropdown(id: string, label: string) {
  const el = $(id)
  if (el.firstChild?.nodeType === Node.TEXT_NODE) {
    if (el.firstChild.nodeValue !== label) el.firstChild.nodeValue = label
  } else el.innerHTML = label + icon('down')
}

export const toggle = <T>(items: T[], key: T) =>
  items.includes(key) ? items.filter((k) => k !== key) : [...items, key]
