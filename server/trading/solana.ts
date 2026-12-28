import { getBase58Decoder, getBase58Encoder } from '@solana/codecs-strings'
import { getTransactionDecoder, type Transaction } from '@solana/transactions'
import { fromBase64 } from '../../src/shared/bytes.ts'
import { type Trading, rpcUrl } from '../env.ts'
import type { ReadTables } from './guards.ts'

// What everything that handles orders needs: checking what came in, and asking Jupiter and Solana.
export type Input = Record<string, unknown>
export type HeadersMap = Record<string, string>

// The 4,096 bytes a version 1 transaction can hold, in base64.
const maxTransaction = 5464
export const base58 = getBase58Encoder()
const encode = getBase58Decoder()
const decoder = getTransactionDecoder()

export function requireInput(ok: unknown): asserts ok {
  if (!ok) throw new Response('Invalid request', { status: 400 })
}
export function allow(ok: boolean) {
  if (!ok) throw new Response(null, { status: 451 })
}
export const hash = async (value: string | ArrayLike<number>) =>
  encode.decode(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value),
      ),
    ),
  )
export function decode(wire: unknown) {
  requireInput(typeof wire === 'string' && wire.length <= maxTransaction)
  return decoder.decode(fromBase64(wire))
}
// The transaction has to carry this wallet's own signature on exactly what it says.
export async function requireSignature({ signatures, messageBytes }: Transaction, wallet: string) {
  const signature = signatures[wallet as keyof typeof signatures]
  requireInput(signature)
  const key = await crypto.subtle.importKey(
    'raw',
    new Uint8Array(base58.encode(wallet)),
    'Ed25519',
    false,
    ['verify'],
  )
  requireInput(
    await crypto.subtle.verify('Ed25519', key, new Uint8Array(signature), new Uint8Array(messageBytes)),
  )
}

const headers = { 'Content-Type': 'application/json' }
export async function upstream<T>(
  url: string,
  body: unknown,
  extra: HeadersMap = {},
  timeout = 12000,
): Promise<T> {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { ...headers, ...extra },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  })
  if (!response.ok) throw new Response(null, { status: response.status })
  return response.json()
}
export const jupiterKey = ({ JUPITER_API_KEY }: Trading): HeadersMap =>
  JUPITER_API_KEY ? { 'x-api-key': JUPITER_API_KEY } : {}

export interface Reply<T> {
  result?: T
  error?: { code: number }
}
export const ask = <T>(env: Pick<Trading, 'HELIUS_API_KEY'>, method: string, params: unknown[]) =>
  upstream<Reply<T>>(rpcUrl(env.HELIUS_API_KEY), { jsonrpc: '2.0', id: 1, method, params })
export async function rpc<T>(
  env: Pick<Trading, 'HELIUS_API_KEY'>,
  method: string,
  params: unknown[],
): Promise<T> {
  const { result } = await ask<T>(env, method, params)
  if (result === undefined) throw new Response(null, { status: 502 })
  return result
}
export const tablesFrom =
  (env: Trading): ReadTables =>
  async (addresses) => {
    const { value } = await rpc<{ value: ({ data: [string] } | null)[] }>(env, 'getMultipleAccounts', [
      addresses,
      { commitment: 'confirmed', encoding: 'base64' },
    ])
    return new Map(value.flatMap((v, i) => (v ? [[addresses[i], fromBase64(v.data[0])]] : [])))
  }
