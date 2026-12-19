export function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

const columns = (width: number) => Math.max(1, Math.min(880, Math.floor(width / 1.85)))
const rows = 174

// The homepage, reduced-motion view and social cards share one seeded landscape.
function points(
  w: number,
  h: number,
  point: (x: number, y: number, size: number, opacity: number, depth: number, ridge: number) => void,
) {
  const rand = random(73)
  const { sin, cos, exp } = Math
  const count = columns(w)
  for (let row = 0; row < rows; row++) {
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

export function terrain(
  ctx: Pick<CanvasRenderingContext2D, 'fillRect' | 'globalAlpha'> & { fillStyle: unknown },
  w: number,
  h: number,
  cutoff = Infinity,
) {
  ctx.fillStyle = '#e4e5ed'
  points(w, h, (x, y, size, opacity) => {
    if (y >= cutoff) return
    ctx.globalAlpha = opacity
    ctx.fillRect(x, y, size, size)
  })
}

export function terrainMesh(w: number, h: number) {
  const vertices = new Float32Array((columns(w) + 8) * rows * 6)
  let i = 0
  points(w, h, (x, y, size, opacity, depth, ridge) => {
    vertices[i++] = (x + size / 2) / w
    vertices[i++] = (y + size / 2) / h
    vertices[i++] = depth
    vertices[i++] = 0.51 + 0.37 * depth - ridge * 0.62 + 0.015 * Math.sin((13 * x) / w + depth * 5)
    vertices[i++] = size
    vertices[i++] = opacity
  })
  return vertices
}
