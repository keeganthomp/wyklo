import type { PaperOrder } from '../trading/paper.ts'
import { clamp } from '../shared/format.ts'

export const limitSlots = 4
const gap = 44
interface Row {
  y: number
  center: number
  edge: string
  count: number
  order?: PaperOrder
  side?: 'buy' | 'sell'
  members?: () => PaperOrder[]
}

// Sort only when the ledger or market changes. A cumulative buy count tells
// us whether a cluster is one-sided without scanning its orders every frame.
export function limitBook(orders: PaperOrder[]) {
  const sorted = orders.toSorted((a, b) => b.limit - a.limit)
  const buys = [0]
  for (const order of sorted) buys.push(buys.at(-1)! + Number(order.buy))
  return (project: (price: number) => number, height: number, position?: number, top = 26) => {
    const bottom = height - 21
    const rows: Row[] = []
    const slots = Math.floor((bottom - top) / gap) + 1
    const point = (y: number) => clamp(y, top, bottom)
    const edge = (first: number, last = first) => (last < 15 ? 'up' : first > height - 15 ? 'down' : '')
    const capacity = Math.min(limitSlots, slots - Number(position !== undefined && slots > 1))
    for (let start = 0; start < sorted.length;) {
      const order = sorted[start]
      const y = project(order.limit)
      const first = point(y)
      // The last available slot absorbs the rest. Binary search works for
      // both linear and log axes, including thousands of offscreen orders.
      let end = rows.length + 1 === capacity ? sorted.length : start + 1
      let hi = sorted.length
      while (end < hi) {
        const mid = Math.floor((end + hi) / 2)
        if (point(project(sorted[mid].limit)) - first < gap) end = mid + 1
        else hi = mid
      }
      const count = end - start
      const n = buys[end] - buys[start]
      rows.push({
        y,
        center: first,
        edge: edge(y, count > 1 && y < 15 ? project(sorted[end - 1].limit) : y),
        count,
        order,
        side: n === count ? 'buy' : n ? undefined : 'sell',
        members: count > 1 ? () => sorted.slice(end - count, end) : undefined,
      })
      start = end
    }
    if (position !== undefined && (slots > 1 || !rows.length)) {
      const y = position ? project(position) : top
      rows.push({ y, center: point(y), edge: edge(y), count: 0 })
      rows.sort((a, b) => a.y - b.y)
    }
    // Only the label moves to avoid a neighbour. The dashed line stays at
    // the exact price. Reserve space for remaining labels at the lower edge.
    let next = top
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      row.center = clamp(row.center, next, bottom - gap * (rows.length - i - 1))
      next = row.center + gap
    }
    return rows
  }
}
