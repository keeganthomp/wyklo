import { type Ticker, assets, isTicker, validUnits } from '../market/assets.ts'
import { fresh, type Market } from '../market/market.ts'
import { read, save } from '../shared/storage.ts'
import { val, money, price } from '../shared/format.ts'
import { $, on, rows } from './dom.ts'
import { dialog, modal, close, notify, toast } from './dialogs.ts'

type Sale = { amount: string; dollars: number }
type Alert = { s: Ticker; target: number; above: boolean } & (
  | Sale
  | { amount?: undefined; dollars?: undefined }
)

let alerts = read<Alert[]>('alerts', []).filter(
  (a) =>
    a &&
    isTicker(a.s) &&
    Number.isFinite(a.target) &&
    a.target > 0 &&
    (a.amount === undefined || (validUnits(a.amount) && Number.isFinite(a.dollars) && a.dollars > 0)),
)
let next = 0,
  index = 0
const isSale = (a: Alert): a is Alert & Sale => a.amount !== undefined
const crossed = (a: Alert, value: number) => (a.above ? value >= a.target : value <= a.target)
const title = (a: Alert) => (a.amount ? a.s + ' sale · ' + money(a.dollars) : a.s)
const format = (a: Alert, value: number) => (a.amount ? money(value) : price(a.s, value))

// No allocation on a normal tick. Only mutate and persist on a crossing.
function tick(s: Ticker, value: number, amount?: string) {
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
function poll(market: Market) {
  const waiting = dialog.open && !dialog.inert && $('waitingAlert')?.dataset
  if (waiting && isTicker(waiting.symbol)) {
    if (fresh(market.quotes[waiting.symbol]) !== undefined)
      open(
        waiting.symbol,
        market,
        undefined,
        Number(waiting.level) || undefined,
        dialog.dataset.sheet === 'alert' ? 'alert' : undefined,
      )
  }
  if (!alerts.length || Date.now() < next) return
  next = Date.now() + 20000
  const sales = new Map<string, Alert & Sale>()
  for (const a of alerts) if (isSale(a)) sales.set(a.s + ':' + a.amount, a)
  if (sales.size) reprice(market, [...sales.values()][index++ % sales.size])
}
async function reprice(market: Market, sale: Alert & Sale) {
  try {
    const { saleValue } = await import('../trading/orders.ts')
    if (document.hidden || !alerts.includes(sale)) return
    const value = await saleValue(market, sale)
    if (document.hidden || value === undefined || !Number.isFinite(value) || !alerts.includes(sale))
      return
    tick(sale.s, value, sale.amount)
  } catch {
    // Wait for the next turn. A chart price cannot stand in for an exit quote.
  }
}

function open(s: Ticker, source: Market | number, sale?: Sale, level?: number, sheet?: 'alert') {
  // Proceeds refer to one specific quote. Price alerts use the latest mark
  // at confirmation in case the market crossed the draft while it was open.
  const latest = () => (typeof source === 'number' ? source : fresh(source.quotes[s]))
  const current = latest()
  const digits = sale ? 2 : assets[s].digits
  const step = 10 ** -digits
  const initial = current && (level ?? Math.max(current * 1.01, current + step))
  const waiting = level
    ? sheet
      ? ''
      : `Your selected price is ${price(s, level)}.`
    : 'You can still manage your alerts.'
  const pending =
    sheet && level
      ? `<label class="field">Price<input id="target" value="${level.toFixed(digits)}" readonly>USD</label>`
      : ''
  const detail = sale
    ? `Track the same quantity of ${s} as this ${money(sale.dollars)} sale. Estimated proceeds are ${money(current)} before network costs.`
    : `Alert me when ${s} crosses this price.`
  modal(
    sale ? 'Proceeds alert' : 'Price alerts',
    (initial
      ? `<p>${detail}</p>
      <label class="field">${sale ? 'Proceeds' : 'Price'}<input id="target" inputmode="decimal" value="${initial.toFixed(digits)}">USD</label>
      <button id="createAlert" class="primary">Create alert</button>
      <p>${sale ? 'Checked periodically while this tab is active. No order is placed.' : 'Keep this tab active for alerts.'}</p>`
      : `${pending}<p role="status" id="waitingAlert" data-symbol="${s}" data-level="${level ?? ''}">Waiting for a fresh ${s} price. ${waiting}</p>`) +
      rows(
        alerts,
        (a, i) => `<div class="entry">
          <span>${title(a)} ${a.above ? 'above' : 'below'} ${format(a, a.target)}</span>
          <button class="minor" id="remove${i}">Remove</button></div>`,
      ),
    sheet,
  )
  alerts.forEach((a, i) =>
    on('remove' + i, () => {
      alerts = alerts.filter((row) => row !== a)
      save('alerts', alerts)
      open(s, source, sale, level, sheet)
    }),
  )
  if (!current) return
  const input = $('target')
  input.oninput = () => input.setCustomValidity('')
  on('createAlert', () => {
    if (!dialog.open || dialog.inert) return
    const mark = latest()
    if (mark === undefined) return toast('Wait for a fresh ' + s + ' price and try again.')
    const target = val(input.value)
    if (
      !target ||
      (sale ? money(target) === money(mark) : price(s, target) === price(s, mark)) ||
      Number(target.toFixed(digits)) !== target
    ) {
      input.setCustomValidity(
        'Enter a different positive amount with up to ' + digits + ' decimal places.',
      )
      input.reportValidity()
      return
    }
    const alert = { s, target, above: target > mark }
    alerts.push(sale ? { ...alert, amount: sale.amount, dollars: sale.dollars } : alert)
    const saved = save('alerts', alerts)
    close()
    notify(
      saved ? s + (sale ? ' proceeds' : ' price') + ' alert created' : 'Alert active until you reload',
    )
  })
}

export default { tick, poll, open }
