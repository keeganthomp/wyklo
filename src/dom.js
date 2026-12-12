import { icon } from './icons.js'
export const $ = (id) => document.getElementById(id)
export const on = (id, fn) => ($(id).onclick = fn)
export const html = (id, markup) => ($(id).innerHTML = markup)
export function setText(el, text) {
  if (el.textContent === text) return
  el.textContent = text
}
export const active = (el, v) => {
  el.classList.toggle('active', !!v)
  if (el.getAttribute('aria-pressed') !== String(!!v)) el.setAttribute('aria-pressed', String(!!v))
}
export const rows = (list, render) => list.map(render).join('')
export const dropdown = (id, label) => html(id, label + icon('down'))
