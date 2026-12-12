// Run with "node scripts/bench.mjs [path/to/other/src]" for a same-process comparison.
import { fixtureBars } from '../tests/fixtures.js'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const bars = fixtureBars()
const last = bars.at(-1)
const price = last[4]
const cases = []
for (const dir of [process.argv[2], 'src'].filter(Boolean)) {
  const { createSeries, studies } = await import(
    resolve(dir, existsSync(resolve(dir, 'core.js')) ? 'core.js' : 'chart/indicators.ts')
  )
  const enabled = Object.keys(studies)
  const series = createSeries(bars, enabled)
  cases.push({
    dir,
    tick(i) {
      last[4] = price + (i % 17) * 0.0001
      series.refresh()
      return series.values.upper.at(-1)
    },
    rebuild() {
      return createSeries(bars, enabled).values.upper.at(-1)
    },
  })
}
console.log(bars.length, 'synthetic candles, all studies · median CPU benchmark in µs/op')
for (const [op, count] of [
  ['tick', 50000],
  ['rebuild', 250],
]) {
  const results = new Map(cases.map((c) => [c.dir, []]))
  for (let round = -5; round < 21; round++) {
    for (const c of cases.reverse()) {
      last[4] = price
      let check = 0
      const start = performance.now()
      for (let i = 0; i < count; i++) check += c[op](i)
      const elapsed = ((performance.now() - start) * 1000) / count
      if (!Number.isFinite(check)) throw Error('Non-finite result')
      if (round >= 0) results.get(c.dir).push(elapsed)
    }
  }
  for (const [dir, samples] of results)
    console.log(op, dir, samples.sort((a, b) => a - b)[10].toFixed(3))
}
