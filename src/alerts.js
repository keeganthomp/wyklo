import { assets, validUnits } from './assets.js'
import { read, save, val, money, price } from './core.js'
import { $, on, rows } from './dom.js'
import { modal, close, notify } from './dialogs.js'

let alerts = read('alerts', []).filter(
  (a) =>
    a &&
    Object.hasOwn(assets, a.s) &&
    Number.isFinite(a.target) &&
    a.target > 0 &&
    (a.amount === undefined || (validUnits(a.amount) && Number.isFinite(a.dollars) && a.dollars > 0)),
)
let next = 0,
  index = 0
const crossed = (a, value) => (a.above ? value >= a.target : value <= a.target)
const title = (a) => (a.amount ? a.s + ' sale · ' + money(a.dollars) : a.s)
const format = (a, value) => (a.amount ? money(value) : price(a.s, value))

// No allocation on a normal tick. Only mutate and persist on a crossing.
export function tick(s, value, amount) {
  let changed = false
  for (let i = alerts.length - 1; i >= 0; i--) {
    const a = alerts[i]
    if (a.s !== s || a.amount !== amount || !crossed(a, value)) continue
    notify(title(a) + ' reached ' + format(a, value))
    alerts.splice(i, 1)
    changed = true
  }
  if (changed) save('alerts', alerts)
}

// The existing visible-tab clock checks one sale every 20s, regardless of
// alert count. Multiple thresholds for the same size share a single quote.
export function poll(market) {
  if (!alerts.length || Date.now() < next) return
  next = Date.now() + 20000
  const sales = new Map()
  for (const a of alerts) if (a.amount) sales.set(a.s + ':' + a.amount, a)
  if (sales.size) reprice(market, [...sales.values()][index++ % sales.size])
}
async function reprice(market, sale) {
  try {
    const { saleValue } = await import('./orders.js')
    if (document.hidden || !alerts.includes(sale)) return
    const value = await saleValue(market, sale)
    if (document.hidden || !Number.isFinite(value) || !alerts.includes(sale)) return
    tick(sale.s, value, sale.amount)
  } catch {
    // Wait for the next turn. A chart price cannot stand in for an exit quote.
  }
}

export function open(s, current = 0, sale) {
  const digits = sale ? 2 : assets[s].digits
  const step = 10 ** -digits
  const initial = Math.max(current * 1.01, current + step)
  const detail = sale
    ? `Track the same quantity of ${s} as this ${money(sale.dollars)} sale. Estimated proceeds are ${money(current)} before network costs.`
    : `Alert me when ${s} crosses this price.`
  modal(
    sale ? 'Proceeds alert' : 'Price alerts',
    `<p>${detail}</p>
      <label class="field">${sale ? 'Proceeds' : 'Price'}<input id="target" inputmode="decimal" value="${initial.toFixed(digits)}">USD</label>
      <button id="createAlert" class="primary">Create alert</button>
      <p>${sale ? 'Checked periodically while this tab is active. No order is placed.' : 'Keep this tab active for alerts.'}</p>` +
      rows(
        alerts,
        (a, i) => `<div class="entry">
          <span>${title(a)} ${a.above ? 'above' : 'below'} ${format(a, a.target)}</span>
          <button class="minor" id="remove${i}">Remove</button></div>`,
      ),
  )
  alerts.forEach((a, i) =>
    on('remove' + i, () => {
      alerts = alerts.filter((row) => row !== a)
      save('alerts', alerts)
      open(s, current, sale)
    }),
  )
  const input = $('target')
  input.oninput = () => input.setCustomValidity('')
  on('createAlert', () => {
    const target = val(input.value)
    if (
      !target ||
      target.toFixed(digits) === current.toFixed(digits) ||
      +target.toFixed(digits) !== target
    ) {
      input.setCustomValidity(
        'Enter a different positive amount with up to ' + digits + ' decimal places.',
      )
      input.reportValidity()
      return
    }
    const alert = { s, target, above: target > current }
    if (sale) {
      alert.amount = sale.amount
      alert.dollars = sale.dollars
    }
    alerts.push(alert)
    const saved = save('alerts', alerts)
    close()
    notify(
      saved ? s + (sale ? ' proceeds' : ' price') + ' alert created' : 'Alert active until you reload',
    )
  })
}
