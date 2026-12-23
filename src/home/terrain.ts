export function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

const columns = (width: number) => Math.max(1, Math.min(880, Math.floor(width / 1.85)))
const rows = 174

// The homepage, reduced-motion view and social cards share one seeded landscape.
function pointRows(
  w: number,
  h: number,
  point: (x: number, y: number, size: number, opacity: number, depth: number, ridge: number) => void,
) {
  const rand = random(73)
  const { sin, cos, exp } = Math
  const count = columns(w)
  return (row: number) => {
    const z = row / rows
    for (let i = -4; i < count + 4; i++) {
      const x = (i + ((row * 0.3) % 1)) / count
      const side = Math.min(1, Math.abs(2 * x - 1) * 1.4)
      const u = x + 0.045 * sin(z * 6 + x * 7) + 0.012 * cos(z * 11 + x * 12)
      const v = z + 0.065 * sin(10 * x + z * 3)
      const peak = (a: number, b: number, c: number, d: number) =>
        exp(-(((u - a) * c) ** 2 + ((v - b) * d) ** 2))
      const ridge =
        0.46 * peak(0.075, 0.26, 5, 4.3) +
        0.33 * peak(0.285, 0.6, 5.8, 4.4) +
        0.54 * peak(0.895, 0.24, 4.5, 4.5) +
        0.31 * peak(0.73, 0.58, 5, 4)
      const wave =
        0.041 * sin(u * 23 + v * 8) + 0.023 * cos(u * 45 - v * 10) + 0.009 * sin(u * 78 + v * 12)
      const y = 0.58 + 0.45 * z - ridge - wave * (side + 0.24)
      const grain = rand()
      const cube = grain * grain * grain
      const dust = cube * cube * cube
      const size = 0.55 + rand() * 0.82
      const opacity = (0.12 + rand() * 0.65) * (0.34 + ridge * 1.35) * (1 - z * 0.64)
      point(x * w + dust * (rand() - 0.5) * 13, y * h - dust * rand() * 46, size, opacity, z, ridge)
    }
  }
}

type Surface = Pick<CanvasRenderingContext2D, 'fillRect' | 'globalAlpha'> & { fillStyle: unknown }
function painter(ctx: Surface, cutoff: number) {
  ctx.fillStyle = '#e4e5ed'
  return (x: number, y: number, size: number, opacity: number) => {
    if (y >= cutoff) return
    ctx.globalAlpha = opacity
    ctx.fillRect(x, y, size, size)
  }
}

// Build-time social cards have no frame budget.
export function terrain(ctx: Surface, w: number, h: number, cutoff = Infinity) {
  const draw = pointRows(w, h, painter(ctx, cutoff))
  for (let row = 0; row < rows; row++) draw(row)
}

// A single seeded pass can paint the still and prepare the animation together.
// Yield between rows so the heading, chart and input never wait for a full mesh.
export async function terrainMesh(
  w: number,
  h: number,
  signal?: AbortSignal,
  ctx?: Surface,
  animate = true,
) {
  const vertices = animate ? new Float32Array((columns(w) + 8) * rows * 6) : undefined
  const paint = ctx && painter(ctx, h * 0.82)
  let i = 0
  const draw = pointRows(w, h, (x, y, size, opacity, depth, ridge) => {
    paint?.(x, y, size, opacity)
    if (!vertices) return
    vertices[i++] = (x + size / 2) / w
    vertices[i++] = (y + size / 2) / h
    vertices[i++] = depth
    vertices[i++] = 0.51 + 0.37 * depth - ridge * 0.62 + 0.015 * Math.sin((13 * x) / w + depth * 5)
    vertices[i++] = size
    vertices[i++] = opacity
  })
  let deadline = performance.now() + 4
  for (let row = 0; row < rows; row++) {
    if (signal?.aborted) return
    draw(row)
    if (row < rows - 1 && performance.now() >= deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      deadline = performance.now() + 4
    }
  }
  return vertices
}

export type Landscape = { width: number; height: number; mesh: Float32Array }
export function landscape(still: HTMLCanvasElement, motion: MediaQueryList) {
  let prepare = motion.matches && !navigator.connection?.saveData
  let job: AbortController | undefined
  let pending: Promise<Landscape | undefined> | undefined
  async function paint(w: number, h: number, signal: AbortSignal) {
    const animate = prepare && motion.matches && !navigator.connection?.saveData
    // Let the browser paint the page first. A detached canvas keeps the previous
    // landscape visible during resize without exposing partially drawn rows.
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (signal.aborted) return
    const back = document.createElement('canvas')
    const ratio = Math.min(devicePixelRatio, 2)
    back.width = Math.round(w * ratio)
    back.height = Math.round(h * ratio)
    const ctx = back.getContext('2d')!
    ctx.scale(ratio, ratio)
    const mesh = await terrainMesh(w, h, signal, ctx, animate)
    if (signal.aborted) return
    still.width = back.width
    still.height = back.height
    still.getContext('2d')!.drawImage(back, 0, 0)
    return mesh ? { width: w, height: h, mesh } : undefined
  }
  new ResizeObserver(([entry]) => {
    job?.abort()
    const { width, height } = entry.contentRect
    if (!width || !height) return
    job = new AbortController()
    pending = paint(width, height, job.signal)
  }).observe(still)
  // Release our reference even when the optional module or WebGL fails.
  return () => {
    const ready = pending
    pending = undefined
    prepare = false
    return ready
  }
}
