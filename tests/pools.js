import { getBase58Encoder } from '@solana/codecs-strings'
import { assets, symbols, usdc } from '../src/market/assets.ts'

const orca = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc'
const raydium = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK'
const base58 = getBase58Encoder()

// A pool account holding this price, in USDC for SOL and in SOL for the rest.
export function poolAccount(symbol, price, { flip = false, owner, quote } = {}) {
  const ray = symbol === 'RAY'
  const [mints, root] = ray ? [[73, 105], 253] : [[101, 181], 65]
  const { mint, decimals } = assets[symbol]
  quote ??= symbol === 'SOL' ? usdc : assets.SOL.mint
  const raw = price * 10 ** ((quote === usdc ? 6 : 9) - decimals)
  const sqrt = BigInt(Math.round(Math.sqrt(flip ? 1 / raw : raw) * 2 ** 64))
  const bytes = Buffer.alloc(653)
  const pair = flip ? [quote, mint] : [mint, quote]
  mints.forEach((at, i) => bytes.set(base58.encode(pair[i]), at))
  bytes.writeBigUInt64LE(sqrt & (2n ** 64n - 1n), root)
  bytes.writeBigUInt64LE(sqrt >> 64n, root + 8)
  return {
    owner: owner ?? (ray ? raydium : orca),
    data: [bytes.toString('base64'), 'base64'],
    executable: false,
    lamports: 1,
    space: bytes.length,
  }
}
// A Token-2022 mint with one extension that doesn't matter here, then its share count.
export function mintAccount({ now = 1, next = now, at = 0 } = {}) {
  const bytes = Buffer.alloc(166 + 4 + 3 + 4 + 56)
  bytes.writeUInt16LE(6, 166)
  bytes.writeUInt16LE(3, 168)
  bytes.writeUInt16LE(25, 173)
  bytes.writeUInt16LE(56, 175)
  bytes.writeDoubleLE(now, 177 + 32)
  bytes.writeBigInt64LE(BigInt(at), 177 + 40)
  bytes.writeDoubleLE(next, 177 + 48)
  return { data: [bytes.toString('base64'), 'base64'] }
}
// Answers for whichever accounts the request names.
export function poolReply({ id, params }, prices, shares = {}, slot = 500) {
  const value = params[0].map((key) => {
    const pool = symbols.find((s) => assets[s].pool === key)
    if (pool) return poolAccount(pool, prices[pool] ?? 1)
    return mintAccount(shares[symbols.find((s) => assets[s].mint === key)])
  })
  return { jsonrpc: '2.0', id, result: { context: { slot }, value } }
}
