import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attempt, patience, Stopped, Unreachable } from '../src/trading/attempt.ts'
import { testMoney } from '../src/instant/vault.ts'
import { practiceVault } from '../src/instant/practice.ts'

const never = () => new Promise(() => {})
const reason = (expected) => (e) => e instanceof Stopped && e.reason === expected
function quiet() {}

test('a wallet that never answers gives up, and a late signature is not sent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let step
  const signed = Promise.withResolvers()
  const sent = t.mock.fn()
  const send = t.mock.fn()
  const result = attempt(async (s) => {
    step = s
    await signed.promise
    s.sent()
    send()
  }, sent)
  t.mock.timers.tick(patience.wallet)
  await assert.rejects(result, reason('silent'))
  assert.ok(step.signal.aborted)
  signed.resolve()
  await new Promise(setImmediate)
  assert.equal(sent.mock.callCount(), 0)
  assert.equal(send.mock.callCount(), 0)
})

test('canceling works until it is sent, then has no effect', async () => {
  const before = new AbortController()
  const waiting = attempt(never, quiet, before.signal)
  before.abort()
  await assert.rejects(waiting, reason('canceled'))

  const after = new AbortController()
  const answer = Promise.withResolvers()
  const sending = attempt(
    (step) => {
      step.sent()
      return answer.promise
    },
    quiet,
    after.signal,
  )
  after.abort()
  answer.resolve('done')
  assert.equal(await sending, 'done')
})

test('only a clear failure says nothing moved once it was sent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const sent = (then) => (step) => {
    step.sent()
    return then()
  }
  const fails = (e) => () => Promise.reject(e)
  await assert.rejects(attempt(fails(Error('User rejected the request')), quiet), reason('canceled'))
  await assert.rejects(attempt(fails(Object.assign(Error(), { code: 4001 })), quiet), reason('canceled'))
  await assert.rejects(attempt(fails(Error('Wallet is locked')), quiet), reason('failed'))
  await assert.rejects(attempt(fails(new Unreachable('No connection.')), quiet), {
    message: 'No connection.',
  })
  // The same words after sending prove nothing.
  await assert.rejects(attempt(sent(fails(Error('Request rejected'))), quiet), reason('unknown'))
  await assert.rejects(attempt(sent(fails(new Stopped('failed'))), quiet), reason('failed'))
  const silent = attempt(sent(never), quiet)
  t.mock.timers.tick(patience.network)
  await assert.rejects(silent, reason('unknown'))
})

test('the practice vault keeps its sums straight and settles a lost trade once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const vault = practiceVault(() => 50)
  // The longest answer takes 2.5 s.
  async function finish(promise) {
    promise.catch(quiet)
    for (let i = 0; i < 30; i++) {
      t.mock.timers.tick(100)
      await new Promise(setImmediate)
    }
    return promise
  }
  const run = (act) => finish(attempt(act, quiet))
  assert.equal((await run(vault.fund)).wallet, testMoney)
  assert.ok((await run(vault.turnOn)).until > Date.now())
  const added = await run((step) => vault.add(100, step))
  assert.equal(added.cash, 100)
  assert.equal(added.wallet, 900)
  const bought = await run((step) => vault.trade({ symbol: 'SOL', buy: true, dollars: 25 }, step))
  assert.deepEqual([bought.cash, bought.held.SOL], [75, 0.5])

  const lost = { symbol: 'SOL', buy: true, dollars: 10.03 }
  await assert.rejects(
    run((step) => vault.trade(lost, step)),
    reason('unknown'),
  )
  const first = await finish(vault.check())
  assert.equal(first.landed, true)
  assert.equal(first.account.cash, 75 - 10.03)
  assert.equal((await finish(vault.check())).landed, false)

  assert.ok(first.account.refund > 0)
  const closed = await run(vault.close)
  assert.deepEqual([closed.cash, closed.until, closed.refund, closed.held], [0, 0, 0, {}])
  assert.equal(closed.wallet, 900 + 75 - 10.03)
})
