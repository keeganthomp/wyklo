import type { Chart } from '../chart/chart.ts'
import type { Ticker } from '../market/assets.ts'
import { clamp, levelInput, money, number, price, quantity, size } from '../shared/format.ts'
import { paperPosition, type PaperAccount, type PaperOrder } from '../trading/paper.ts'
import { limitBook, limitSlots } from './paper-levels.ts'
import { $, moveY, setText } from './dom.ts'

// What a finished order did, paper or live.
export interface Fill {
  symbol: Ticker
  buy: boolean
  units: number
  price: number
  at: number
}
interface Actions {
  edit(order: PaperOrder, price?: string): void
  orders(orders: PaperOrder[]): void
  sell(): void
}

function marker(
  root: HTMLElement,
  name: string,
  button: HTMLElement = document.createElement('button'),
) {
  const line = document.createElement('div')
  line.className = name
  if (button.tagName === 'BUTTON') button.setAttribute('aria-haspopup', 'dialog')
  line.append(button)
  root.append(line)
  return { line, button }
}

// Keep the gesture out of chart pan, pin and shared cursor handling. Measure
// the plot once on capture. Only the private preview moves during the drag.
// The market is as far as it goes, since a limit past it would trade at once.
function bindDrag(
  chart: Chart,
  item: ReturnType<typeof marker>,
  actions: Actions,
  restore: () => void,
  market: () => number | undefined,
) {
  const { button, line } = item
  let order: PaperOrder | undefined
  let drag: { id: number; top: number; start: number; order: PaperOrder } | undefined
  let moved = false
  let members: (() => PaperOrder[]) | undefined
  let pressed: PaperOrder | undefined
  function cancel(redraw = true) {
    if (!drag) return
    drag = undefined
    line.classList.remove('moving')
    if (redraw) restore()
  }
  button.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0 || drag) return
    moved = false
    pressed = order
    if (!order) return
    chart.stopMotion()
    button.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, top: chart.el.getBoundingClientRect().top, start: e.clientY, order }
  }
  function preview(e: PointerEvent) {
    if (!drag || drag.id !== e.pointerId) return
    if (!moved && Math.abs(e.clientY - drag.start) < 5) return
    moved = true
    const mark = market()
    const edge = mark && chart.y(mark)
    const top = edge && drag.order.buy ? clamp(edge + 1, 1, chart.bottom - 1) : 1
    const bottom = edge && !drag.order.buy ? clamp(edge - 1, 1, chart.bottom - 1) : chart.bottom - 1
    const y = clamp(e.clientY - drag.top, top, bottom)
    const text = levelInput(chart.sym, chart.value(y))
    if (!text) return
    line.classList.add('moving')
    line.classList.remove('outside')
    line.dataset.edge = ''
    button.style.translate = ''
    moveY(line, Math.round(y))
    setText(button, (drag.order.buy ? 'Buy ' : 'Sell ') + price(chart.sym, Number(text)))
    return text
  }
  button.onpointermove = preview
  button.onpointerup = (e) => {
    if (!drag || drag.id !== e.pointerId) return
    const original = drag.order
    const target = preview(e)
    const inside = e.clientY >= drag.top && e.clientY <= drag.top + chart.bottom
    cancel()
    if (inside && target) actions.edit(original, target)
  }
  button.onlostpointercapture = button.onpointercancel = () => {
    if (drag) {
      moved = true
      cancel()
    }
  }
  button.onkeydown = (e) => {
    if (e.key === 'Escape' && drag) {
      e.stopPropagation()
      moved = true
      cancel()
    }
  }
  button.onclick = (e) => {
    if (e.detail && (moved || pressed !== order)) return
    if (order) actions.edit(order)
    else if (members) actions.orders(members())
  }
  return {
    ...item,
    cancel() {
      if (drag) moved = true
      cancel(false)
    },
    update(next: PaperOrder, count: number, side?: string, cluster?: () => PaperOrder[]) {
      if (drag) return false
      members = cluster
      const group = count > 1
      const current = group ? undefined : next
      if (order !== current || group || moved) {
        order = current
        line.classList.toggle('group', group)
        if (line.dataset.side !== (side ?? '')) line.dataset.side = side ?? ''
        setText(
          button,
          group
            ? number(count, 0) + (side === 'buy' ? ' buys' : side === 'sell' ? ' sells' : ' limits')
            : (next.buy ? 'Buy ' : 'Sell ') + price(next.symbol, next.limit),
        )
        const title = group ? 'Open orders' : 'Edit limit or drag to change price'
        if (button.title !== title) button.title = title
      }
      return true
    },
  }
}

function show(el: HTMLElement, visible: boolean) {
  if (el.hidden !== !visible) el.hidden = !visible
}

const empty = limitBook([])

// Private DOM only. The exported canvas and the room protocol never receive
// these prices, balances or gestures. Work per chart paint is bounded.
export function paperChart(chart: Chart, actions: Actions) {
  const root = $('paperLevels')
  const position = marker(root, 'entryLevel')
  const profit = document.createElement('strong')
  const label = document.createElement('span')
  position.button.append(label, profit)
  position.button.onclick = actions.sell
  const receipt = marker(root, 'fillLevel', document.createElement('output'))
  receipt.line.hidden = true
  let expiry: ReturnType<typeof setTimeout>
  let fill = 0
  let symbol: Ticker
  let holding: ReturnType<typeof paperPosition>
  let book: ReturnType<typeof limitBook> | undefined
  let mark: number | undefined
  let width = 0
  const limits = Array.from({ length: limitSlots }, () =>
    bindDrag(chart, marker(root, 'limitLevel'), actions, paint, () => mark),
  )
  for (const name of ['pointerdown', 'pointermove', 'dblclick', 'keydown'])
    root.addEventListener(name, (e) => e.stopPropagation())
  function clearFill() {
    clearTimeout(expiry)
    fill = 0
    receipt.line.hidden = true
  }
  function paint() {
    const visible =
      chart.sym === symbol &&
      chart.bars.length > 0 &&
      !chart.awaitingProjection &&
      chart.bottom >= 84 &&
      !!(holding || book || fill)
    show(root, visible)
    if (!visible) return
    if (width !== chart.W) root.style.width = (width = chart.W) + 'px'
    const anchor = fill || (holding ? (holding.entry ?? 0) : undefined)
    // Leave the indicator legend clear on taller, wide charts.
    const top = chart.W >= 480 && chart.bottom > 145 ? 52 : 26
    const rows = (book ?? empty)(chart.y, chart.bottom, anchor, top)
    let used = 0
    let hasAnchor = false
    for (const { y, center, edge, order, count, side, members } of rows) {
      const slot = order ? limits[used++] : undefined
      if (order && slot && !slot.update(order, count, side, members)) continue
      if (!slot) hasAnchor = true
      const { line, button } = slot ?? (fill ? receipt : position)
      if (line.hidden) line.hidden = false
      const outside = !!edge || (!slot && !anchor)
      if (line.dataset.edge !== edge) line.dataset.edge = edge
      line.classList.toggle('outside', outside)
      const point = outside || count > 1 ? center : y
      moveY(line, Math.round(point))
      button.style.translate = center === point ? '' : '0 ' + Math.round(center - point) + 'px'
    }
    show(position.line, hasAnchor && !fill)
    show(receipt.line, hasAnchor && !!fill)
    for (let i = used; i < limits.length; i++) if (!limits[i].line.hidden) limits[i].line.hidden = true
  }
  function updatePrice(value?: number) {
    if (mark === value) return
    mark = value
    if (!holding?.entry) return
    const pnl = mark ? (mark - holding.entry) * holding.units : undefined
    setText(
      profit,
      pnl === undefined ? '' : (pnl >= 0.005 ? '+' : '') + money(Math.abs(pnl) < 0.005 ? 0 : pnl),
    )
    profit.className = !pnl || Math.abs(pnl) < 0.005 ? '' : pnl > 0 ? 'gain' : 'loss'
  }
  return {
    paint,
    updatePrice,
    reset(account: PaperAccount | undefined, s: Ticker) {
      for (const slot of limits) slot.cancel()
      if (!account || symbol !== s) clearFill()
      symbol = s
      holding = account && paperPosition(account, s)
      const orders = account?.orders.filter((o) => o.symbol === s)
      book = orders?.length ? limitBook(orders) : undefined
      mark = undefined
      setText(profit, '')
      position.button.style.translate = ''
      if (holding) {
        setText(label, holding.entry ? 'Avg ' + price(s, holding.entry) : quantity(s, holding.units))
        position.button.title = 'Sell ' + s + ' · ' + quantity(s, holding.units)
      }
      paint()
    },
    filled(trade: Fill) {
      if (trade.symbol !== symbol) return false
      clearFill()
      fill = trade.price
      const what = (trade.buy ? 'Bought ' : 'Sold ') + size(symbol, trade.units)
      setText(receipt.button, what + ' at ' + price(symbol, fill))
      receipt.line.dataset.side = trade.buy ? 'buy' : 'sell'
      paint()
      expiry = setTimeout(() => {
        clearFill()
        paint()
      }, 2400)
      return !root.hidden && !receipt.line.hidden
    },
  }
}
