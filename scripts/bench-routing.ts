// Unsigned routing only. No wallet access, signing, submission or customer data.
import { generateKeyPairSync } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { getBase58Decoder } from '@solana/codecs-strings'
import { assets, usdc, validUnits } from '../src/market/assets.ts'

const rounds = Number(process.argv[2] ?? 24)
if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100) throw Error('Choose 1 to 100 rounds.')
const mint = assets.SOL.mint
const publicKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' })
const taker = getBase58Decoder().decode(publicKey.subarray(-32))
const key = process.env.JUPITER_API_KEY
const modes = ['standard', 'fast', 'order'] as const
type Mode = (typeof modes)[number]
interface Observation {
  ms: number
  upstream?: number
  out: number
}
const samples: Record<Mode, Observation[]> = { standard: [], fast: [], order: [] }
const deltas: number[] = []

function stats(values: number[]) {
  if (!values.length) return null
  values.sort((a, b) => a - b)
  const at = (p: number) => Number(values[Math.ceil(p * values.length) - 1].toFixed(2))
  return { n: values.length, p50: at(0.5), p95: at(0.95) }
}

async function request(mode: Mode, amount: string) {
  const build = mode !== 'order'
  const params = new URLSearchParams({ inputMint: usdc, outputMint: mint, amount })
  if (build) {
    params.set('taker', taker)
    params.set('transactionVersion', '1')
  }
  if (mode === 'fast') params.set('mode', 'fast')
  const endpoint = build ? 'build' : 'order'
  const start = performance.now()
  const response = await fetch('https://api.jup.ag/swap/v2/' + endpoint + '?' + params, {
    headers: key ? { 'x-api-key': key } : {},
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) {
    if (response.status === 429) await wait(10000)
    throw Error('HTTP ' + response.status)
  }
  const data = await response.json()
  const ms = performance.now() - start
  if (
    data.inputMint !== usdc ||
    data.outputMint !== mint ||
    data.inAmount !== amount ||
    !validUnits(data.outAmount) ||
    !Number.isSafeInteger(Number(data.outAmount)) ||
    data.error ||
    data.errorCode ||
    (build && !data.swapInstruction)
  )
    throw Error('Invalid quote')
  const header = response.headers.get('x-envoy-upstream-service-time')
  const upstream = header && Number.isFinite(Number(header)) ? Number(header) : undefined
  return { ms, upstream, out: Number(data.outAmount) }
}

// Rotate all six permutations so no route systematically benefits from going first.
for (let i = 0; i < rounds; i++) {
  const order = [...modes.slice(i % 3), ...modes.slice(0, i % 3)]
  if (i % 2) order.reverse()
  const amount = String([10, 100, 1000][Math.floor(i / 6) % 3] * 1e6)
  const pair: Partial<Record<Mode, Observation>> = {}
  for (const mode of order) {
    try {
      const observation = await request(mode, amount)
      samples[mode].push(observation)
      pair[mode] = observation
    } catch (e) {
      console.error(mode, e instanceof Error ? e.message : 'Failed')
    }
    await wait(1150)
  }
  if (pair.standard && pair.fast) deltas.push(10000 * (pair.fast.out / pair.standard.out - 1))
  console.log(JSON.stringify({ round: i + 1, amount, ...pair }))
}
for (const mode of modes) {
  const rows = samples[mode]
  console.log(
    mode,
    JSON.stringify({
      errors: rounds - rows.length,
      roundTripMs: stats(rows.map((r) => r.ms)),
      upstreamHeaderMs: stats(rows.flatMap((r) => r.upstream ?? [])),
    }),
  )
}
console.log('Fast vs standard output (bps, sequential quotes)', stats(deltas))
if (modes.some((mode) => !samples[mode].length)) process.exitCode = 1
