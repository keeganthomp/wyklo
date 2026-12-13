export function random(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

export function terrain(
  ctx: Pick<CanvasRenderingContext2D, 'fillRect' | 'globalAlpha'> & { fillStyle: unknown },
  w: number,
  h: number,
) {
  const rand = random(73)
  const { sin, cos, exp } = Math
  const count = Math.min(880, Math.floor(w / 1.85))
  ctx.fillStyle = '#e4e5ed'
  for (let row = 0; row < 174; row++) {
    const z = row / 174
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
      const dust = rand() ** 9
      const size = 0.55 + rand() * 0.82
      ctx.globalAlpha = (0.12 + rand() * 0.65) * (0.34 + ridge * 1.35) * (1 - z * 0.64)
      ctx.fillRect(x * w + dust * (rand() - 0.5) * 13, y * h - dust * rand() * 46, size, size)
    }
  }
}
