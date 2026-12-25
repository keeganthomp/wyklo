import { dayChange, percent, tone, type DailyPrice } from './format.ts'
import { palette } from './palette.ts'

// The same curve as --ease in base.css.
export const ease = 'cubic-bezier(0.2, 0.7, 0.2, 1)'
export const reducedMotionQuery = '(prefers-reduced-motion: reduce)'
export const reducedMotion = () => globalThis.matchMedia?.(reducedMotionQuery).matches ?? true

const amount = (text: string) => Number(text.replace(/[$,]/g, ''))

// Tint only the digits that moved, then let them settle back into the price.
export function showPrice(el: Element, text: string) {
  const previous = el.textContent
  if (previous === text) return
  const move = amount(text) - amount(previous)
  if (!previous || !move || document.hidden || reducedMotion()) {
    el.textContent = text
    return
  }
  let same = 0
  while (previous[same] === text[same]) same++
  const digits = document.createElement('span')
  digits.textContent = text.slice(same)
  el.replaceChildren(text.slice(0, same), digits)
  digits.animate([{ color: move > 0 ? palette.up : palette.down }, {}], { duration: 900, easing: ease })
}

export function showChange(el: Element, q: DailyPrice, pct = dayChange(q)) {
  const text = percent(pct)
  if (el.textContent !== text) el.textContent = text
  const color = tone(pct)
  if (el.className !== color) el.className = color
}
