// What browsers can and cannot get out of the gate.
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { address } from '@solana/kit'
import { KoraError, KoraErrorCode } from '@solana/kora'
import { gate } from '../gate.ts'
import { priceKeeper } from '../prices.ts'
import { Refused } from '../sponsor.ts'
import { newSigner } from './chain.ts'

const ORIGIN = 'https://wyklo.test'
const WALLET = '9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ'
const accounts = [address(WALLET), address(WALLET)] as const
let sending: () => Promise<{ signature: string; landed: boolean | undefined }>
let url: string
const server = gate({
  origins: [ORIGIN],
  feeWallet: WALLET,
  prices: async () => ({ dollars: 59, time: Math.floor(Date.now() / 1000) - 1, accounts }),
  send: () => sending(),
})
before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => server.close())

const post = (path: string, body: string, origin = ORIGIN) =>
  fetch(url + path, { method: 'POST', headers: { origin }, body })

test('answers only the sites it knows', async () => {
  assert.equal((await post('/prices', '{"symbol":"SOL"}', 'https://evil.test')).status, 403)
  assert.equal((await fetch(url + '/prices', { method: 'POST' })).status, 403)
  const answer = await post('/prices', '{"symbol":"SOL"}')
  assert.equal(answer.headers.get('access-control-allow-origin'), ORIGIN)
  const { dollars, age } = (await answer.json()) as { dollars: number; age: number }
  assert.equal(dollars, 59)
  assert.ok(age >= 1_000 && age < 3_000)
})

test('refuses what is not a market, not JSON or too large', async () => {
  for (const body of ['{"symbol":"DOGE"}', '{"symbol":"constructor"}', '{}', 'null', 'nope'])
    assert.equal((await post('/prices', body)).status, 400)
  const large = JSON.stringify({ transaction: 'A'.repeat(7_000) })
  assert.deepEqual(await (await post('/send', large)).json(), { error: 'Too large' })
})

test('says that nothing was sent only when that is certain', async () => {
  const answer = async (error: Error) => {
    sending = () => Promise.reject(error)
    const response = await post('/send', '{"transaction":"AA=="}')
    return [response.status, ((await response.json()) as { error: string }).error]
  }
  assert.deepEqual(await answer(new Refused('Already sent')), [400, 'Already sent'])
  const refused = new KoraError(KoraErrorCode.InvalidTransaction, 'simulation failed for secret-key')
  assert.deepEqual(await answer(refused), [400, 'The vault refused it.'])
  const moved = new KoraError(KoraErrorCode.InvalidTransaction, 'secret-key custom program error: 0xc')
  assert.deepEqual(await answer(moved), [400, 'The price moved.'])
  // The connection to Kora or Solana broke, so the order may be on its way.
  for (const error of [
    new KoraError(KoraErrorCode.RpcError, 'rpc.example/secret'),
    new Error('ECONNRESET'),
  ])
    assert.deepEqual(await answer(error), [502, 'That didn’t go through.'])
})

test('people who ask for a price together share one post, and a failed one is tried again', async () => {
  let posts = 0
  let fail = true
  const prices = priceKeeper({
    payer: await newSigner(),
    seed: 'test',
    rent: 1,
    exists: async () => true,
    dollars: async () => 59,
    send: async () => {
      posts++
      if (fail) throw new Error('busy')
    },
  })
  await assert.rejects(prices('SOL'))
  fail = false
  await Promise.all(Array.from({ length: 20 }, () => prices('SOL')))
  assert.equal(posts, 2)
  await prices('BTC')
  assert.equal(posts, 3)
})
