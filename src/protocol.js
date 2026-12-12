// Only chart coordinates cross the wire. Never screen pixels, HTML or account data.
export const drawingModes = {
  cross: 'Crosshair',
  trend: 'Trend line',
  horizontal: 'Horizontal line',
  fib: 'Fibonacci retracement',
  rect: 'Rectangle',
  brush: 'Brush',
  text: 'Text',
  ruler: 'Measure',
}
export const point = (p) =>
  Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && Math.abs(v) < 1e12)
export function shape(input, preview = false) {
  const { kind, points, text } = input ?? {}
  if (
    typeof kind !== 'string' ||
    !Object.hasOwn(drawingModes, kind) ||
    kind === 'cross' ||
    !Array.isArray(points)
  )
    return
  const n = points.length
  if (
    kind === 'brush'
      ? n < 1 || n > (preview ? 64 : 1024)
      : n !== (kind === 'text' || kind === 'horizontal' ? 1 : 2)
  )
    return
  if (!points.every(point)) return
  if (kind === 'text') {
    if (typeof text !== 'string' || !text.trim() || text.length > 80) return
    return { kind, points, text }
  }
  return { kind, points }
}
