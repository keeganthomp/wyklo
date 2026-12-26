import { clamp } from '../shared/format.ts'

export const badgeHeight = 22
interface Level {
  at: number
  y: number
}

// Put each price beside its line, moving it only to stay clear of the live price, its neighbors and
// the edges. Levels arrive from the top down. A label keeps its side of the live price until the two
// are well apart, so it holds still while the market trades around it.
export function placeLevels(
  levels: Level[],
  bottom: number,
  live: number | undefined,
  sides: Map<number, boolean>,
) {
  const top = badgeHeight / 2 + 1
  const end = bottom - top
  const above = levels.filter(({ at, y }) => {
    if (live === undefined) return true
    const near = Math.abs(y - live) < badgeHeight
    const side = (near ? sides.get(at) : undefined) ?? y < live
    sides.set(at, side)
    return side
  })
  if (sides.size > levels.length)
    for (const at of sides.keys()) if (!levels.some((level) => level.at === at)) sides.delete(at)
  const below = levels.filter((level) => !above.includes(level))
  // When there are more than fit, the ones nearest the live price stay.
  const stack = (rows: Level[], from: number, to: number) => {
    let next = from
    return rows.map(({ at, y }, i) => {
      const place = clamp(y, next, to - badgeHeight * (rows.length - i - 1))
      next = place + badgeHeight
      return { at, y: place }
    })
  }
  const room = (from: number, to: number) => Math.max(0, Math.floor((to - from) / badgeHeight) + 1)
  const ceiling = live === undefined ? end : live - badgeHeight
  const floor = live === undefined ? end : live + badgeHeight
  const upper = room(top, ceiling)
  return [
    ...stack(upper ? above.slice(-upper) : [], top, ceiling),
    ...stack(below.slice(0, room(floor, end)), floor, end),
  ]
}
