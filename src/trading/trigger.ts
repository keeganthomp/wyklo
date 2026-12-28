import { getBase58Decoder } from '@solana/codecs-strings'
import { assets, symbols, usdc, validUnits, type Ticker } from '../market/assets.ts'
import { HttpError } from '../shared/api.ts'
import { toBase64 } from '../shared/bytes.ts'
import { isObject, isPositive } from '../shared/checks.ts'
import { limitOrders } from '../shared/limits.ts'
import { attempt, Stopped, wait } from './attempt.ts'
import { isAddress, type LimitOrder, type Order, type Result, type Signable } from './contracts.ts'
import { submitOnce } from './intent.ts'
import { inTime } from './live.ts'
import { type Connection, signMessage, signOrder, type Taker } from './wallet.ts'

// Limit orders live at Jupiter, which holds their money and fills them. The browser talks to it
// directly, so nothing about canceling an order depends on Wyklo's server.
// https://developers.jup.ag/docs/trigger
const api = 'https://api.jup.ag/trigger/v2'
const timeoutMs = 20000
// Jupiter's transactions expire about a minute after they are made.
const approvalMs = 45000
// How long after its last use a sign-in is trusted without asking.
const freshMs = 10 * 60_000
// How long a deposit made ahead of the tap stays good, with time left to approve it.
const preparedMs = 12000
// Jupiter takes an answer for five minutes.
const questionMs = 3 * 60_000
const depositKey = ({ inputMint, outputMint, amount }: Order) => [inputMint, outputMint, amount].join()
const pageSize = 100
const dayMs = 86_400_000
const encode = getBase58Decoder()

type Input = Record<string, unknown>
interface Session {
  access: string
  refresh: string
  // When Jupiter last accepted it.
  proven: number
}
export interface Steps {
  // The wallet is about to open, to sign in or to approve.
  asking(what: 'sign in' | 'approve'): void
  sent(): void
  cancel?: AbortSignal
}
export interface OpenLimits {
  orders: LimitOrder[]
  // Orders in the same account that Wyklo can't draw, such as other pairs or a stop loss.
  others: number
}
// How an order that is no longer open ended.
export interface Ended {
  state: string
  // Base units that went in and came out.
  input?: string
  output?: string
}

// Jupiter writes these for people. Keep one only if it is plain and short.
const plain = (text: unknown) =>
  typeof text === 'string' && /^[\w $%.,:;'()/-]{4,140}$/.test(text) ? text.replace(/\.?$/, '.') : ''
async function request<T>(method: string, path: string, body?: object, token?: string) {
  const response = await fetch(api + path, {
    method,
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: body && JSON.stringify(body),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.ok) return (await response.json()) as T
  const { error } = await response.json().catch(() => ({}))
  throw new HttpError(plain(error), response)
}
const isStatus = (e: unknown, ...codes: number[]) => e instanceof HttpError && codes.includes(e.status)
// Jupiter read the request and said no. Anything else leaves doubt.
const refused = (e: unknown) => isStatus(e, 400, 401, 403, 404, 422, 429)

function invalid(): never {
  throw new Stopped('failed', 'Jupiter sent an unexpected answer.')
}
function reason(e: unknown): never {
  if (isStatus(e, 429)) throw new Stopped('failed', 'Jupiter is busy. Try again in a moment.')
  if (e instanceof HttpError && e.message) throw new Stopped('failed', e.message)
  throw e
}

// Jupiter counts requests per network over about ten seconds. These waits outlast that, so a busy moment
// delays an order or a cancel instead of stopping it.
const busyWaits = [2000, 4000, 6000]
async function patient<T>(send: () => Promise<T>): Promise<T> {
  for (const ms of busyWaits) {
    try {
      return await send()
    } catch (e) {
      if (!isStatus(e, 429)) throw e
      await wait(ms)
    }
  }
  return send()
}
// Sending the same signed step again can't move money twice, so a lost answer is worth asking for again.
async function insist<T>(send: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await patient(send)
    } catch (e) {
      if (tries === 1 && refused(e)) throw e
      // An earlier try may have gone through, so a no now proves nothing.
      if (tries === 4 || refused(e)) throw new Stopped('unknown')
      await wait(tries * 1000)
    }
  }
}

const tickers = new Map<unknown, Ticker>(symbols.map((s) => [assets[s].mint, s]))
const units = (value: unknown) => (value === '0' || validUnits(value) ? value : undefined)
const states: Partial<Record<string, LimitOrder['state']>> = {
  pending: 'placing',
  open: 'open',
  executing: 'filling',
  pending_withdraw: 'returning',
  failed: 'returning',
}
const moved = (events: unknown, type: string) =>
  Array.isArray(events) && events.some((e) => e?.type === type && e.state === 'success')

// One order as Wyklo shows it, or undefined for a kind it doesn't place.
export function readLimit(
  row: Input,
  shares: (symbol: Ticker) => number | undefined,
): LimitOrder | undefined {
  const { id, orderType, triggerCondition, inputMint, outputMint, triggerMint } = row
  const buy = inputMint === usdc
  const symbol = tickers.get(buy ? outputMint : inputMint)
  const left = units(row.remainingInputAmount)
  const state = states[String(row.orderState)] ?? 'open'
  if (
    typeof id !== 'string' ||
    !/^[\w-]{8,64}$/.test(id) ||
    orderType !== 'single' ||
    isPositive(row.trailingBps) ||
    !symbol ||
    (!buy && outputMint !== usdc) ||
    triggerMint !== assets[symbol].mint ||
    triggerCondition !== (buy ? 'below' : 'above') ||
    !isPositive(row.triggerPriceUsd) ||
    !left
  )
    return
  const amount = buy
    ? Number(left) / 1e6
    : (Number(left) / 10 ** assets[symbol].decimals) * (shares(symbol) ?? 1)
  return { id, symbol, buy, amount, limit: row.triggerPriceUsd, expires: Number(row.expiresAt), state }
}
// Whether an order Jupiter calls finished may still hold money: it took a deposit and never gave it back.
export const stranded = ({ orderState, events }: Input) =>
  orderState === 'failed' &&
  moved(events, 'deposit') &&
  !moved(events, 'withdrawal') &&
  !moved(events, 'fill')

// One wallet's limit orders.
export function limitDesk(connection: Connection & { taker: Taker }) {
  const { address } = connection.taker
  // In memory only, as Jupiter asks. A stolen one could cancel or move orders, though never withdraw.
  let session: Session | undefined
  let renewing: Promise<void> | undefined
  let asked: { at: number; words: Promise<Input> } | undefined
  let receiver: Promise<string> | undefined
  let prepared: { key: string; at: number; deposit: Promise<Signable> } | undefined

  function keep(answer: Input) {
    const { accessToken, refreshToken } = answer
    if (typeof accessToken !== 'string' || typeof refreshToken !== 'string') return invalid()
    session = { access: accessToken, refresh: refreshToken, proven: Date.now() }
  }
  // Each renewal retires the last token, so two at once would end the session.
  function renew() {
    const { refresh: refreshToken } = session!
    renewing ??= request<Input>('POST', '/auth/refresh', { refreshToken })
      .then(keep)
      .catch((e) => {
        if (refused(e) && !isStatus(e, 429)) session = undefined
        throw e
      })
      .finally(() => (renewing = undefined))
    return renewing
  }
  async function call<T>(method: string, path: string, body?: object): Promise<T> {
    const used = session?.access
    try {
      const answer = await request<T>(method, path, body, used)
      if (session) session.proven = Date.now()
      return answer
    } catch (e) {
      if (!isStatus(e, 401) || !session) throw e
      if (session.access === used) await renew()
      return request<T>(method, path, body, session?.access)
    }
  }

  // The words to sign, asked for ahead of time so the wallet can open on the tap.
  function question() {
    if (!asked || Date.now() - asked.at > questionMs) {
      const words = request<Input>('POST', '/auth/challenge', { walletPubkey: address, type: 'message' })
      asked = { at: Date.now(), words }
      words.catch(() => (asked = undefined))
    }
    return asked.words
  }
  async function signIn(signal: AbortSignal, asking: Steps['asking']) {
    if (session && Date.now() - session.proven < freshMs) return
    if (session) {
      // Find out now, not halfway through an order, whether Jupiter still knows this visit.
      await call('GET', '/orders/history?state=active&limit=1').catch((e) => {
        if (session) throw e
      })
      if (session) return
    }
    const { challenge } = await question().catch(question)
    asked = undefined
    // Only ever sign words, and only ones about this wallet.
    if (
      typeof challenge !== 'string' ||
      !/^[\x20-\x7e\n]{40,600}$/.test(challenge) ||
      !challenge.includes(address) ||
      !challenge.includes('Jupiter')
    )
      return invalid()
    signal.throwIfAborted()
    asking('sign in')
    const signature = encode.decode(await signMessage(connection, challenge))
    signal.throwIfAborted()
    keep(
      await request<Input>('POST', '/auth/verify', {
        type: 'message',
        walletPubkey: address,
        signature,
        authMode: 'access_refresh',
      }),
    )
  }
  // Jupiter's account for this wallet. It never changes, so ask once.
  function vault() {
    receiver ??= call<Input>('GET', '/vault')
      .catch((e) => {
        if (isStatus(e, 404)) return call<Input>('GET', '/vault/register')
        throw e
      })
      .then(({ vaultPubkey }) => (isAddress(vaultPubkey) ? vaultPubkey : invalid()))
      .catch((e) => {
        receiver = undefined
        throw e
      })
    return receiver
  }
  async function craft({ inputMint, outputMint, amount }: Order): Promise<Signable> {
    const ask = () =>
      call<Input>('POST', '/deposit/craft', {
        inputMint,
        outputMint,
        userAddress: address,
        amount,
        orderType: 'price',
        orderSubType: 'single',
      })
    const [holder, deposit] = await Promise.all([
      vault(),
      // Only a wallet's very first order has to wait for its account to exist.
      ask().catch((e) => {
        if (isStatus(e, 403, 404)) return vault().then(ask)
        throw e
      }),
    ])
    if (deposit.receiverAddress !== holder || deposit.mint !== inputMint || deposit.amount !== amount)
      return invalid()
    return toSign(deposit)
  }
  // The deposit asked for while someone was typing, if it is this one and has time left. Each is used once.
  function take(order: Order) {
    const ready = prepared?.key === depositKey(order) && Date.now() - prepared.at < preparedMs
    const deposit = ready ? prepared!.deposit : undefined
    prepared = undefined
    return deposit
  }
  function toSign({ transaction, requestId, cancelRequestId }: Input): Signable {
    const id = requestId ?? cancelRequestId
    if (typeof transaction !== 'string' || typeof id !== 'string' || !id) return invalid()
    return { taker: address, transaction, requestId: id, signBy: Date.now() + approvalMs }
  }
  async function history(state: 'active' | 'past', enough = Infinity) {
    const found: Input[] = []
    for (let total = 1; found.length < Math.min(total, enough);) {
      const path = `/orders/history?state=${state}&limit=${pageSize}&offset=${found.length}`
      const { orders, pagination } = await call<{ orders: Input[]; pagination: { total: number } }>(
        'GET',
        path,
      )
      if (!Array.isArray(orders) || !orders.every(isObject)) return invalid()
      if (!orders.length) break
      found.push(...orders)
      total = Number(pagination?.total) || 0
    }
    return found
  }

  return {
    address,
    get signedIn() {
      return !!session
    },
    signIn: ({ asking, sent, cancel }: Steps) =>
      attempt((step) => signIn(step.signal, asking).catch(reason), sent, cancel),

    // Everything that still holds money, and how the known orders that are over ended. A thorough look
    // goes all the way back. Others only read the past when a known order is no longer active, so watching
    // costs one request each time.
    async open(
      shares: (symbol: Ticker) => number | undefined,
      known: readonly string[],
      thorough: boolean,
    ): Promise<OpenLimits & { ended: Map<string, Ended> }> {
      const active = await history('active')
      const gone = known.filter((id) => !active.some((row) => row.id === id))
      const past = thorough || gone.length ? await history('past', thorough ? Infinity : pageSize) : []
      const rows = [...active, ...past.filter(stranded)]
      const orders = rows.map((row) => readLimit(row, shares)).filter((o) => o !== undefined)
      const ended = new Map<string, Ended>()
      for (const row of past)
        if (gone.includes(String(row.id)) && !stranded(row))
          ended.set(String(row.id), {
            state: String(row.orderState),
            input: units(row.inputUsed),
            output: units(row.outputAmount),
          })
      return { orders, others: rows.length - orders.length, ended }
    },

    // Get the deposit ready before it is asked for, so a tap goes straight to the wallet.
    prepare(order: Order) {
      const key = depositKey(order)
      if (!session) return void question().catch(() => {})
      if (prepared?.key === key && Date.now() - prepared.at < preparedMs) return
      const deposit = craft(order)
      deposit.catch(() => {})
      prepared = { key, at: Date.now(), deposit }
    },

    // The deposit and the order are one step at Jupiter, so money never leaves without an order to show for it.
    place(order: Order, { asking, sent, cancel }: Steps): Promise<LimitOrder> {
      const started = Date.now()
      const expires = started + limitOrders.days * dayMs
      const { symbol, buy, mark, inputMint, outputMint, amount, shares = 1 } = order
      let id = ''
      async function deposited(signal: AbortSignal) {
        await signIn(signal, asking)
        const ahead = await take(order)?.catch(() => undefined)
        const deposit = ahead ?? (await patient(() => craft(order)))
        signal.throwIfAborted()
        return deposit
      }
      return attempt(
        async (step) => {
          const deposit = await deposited(step.signal).catch(reason)
          const submission = { ...deposit, intent: crypto.randomUUID(), started }
          await submitOnce(
            submission,
            async () => {
              asking('approve')
              const signed = await inTime(signOrder(connection, deposit, true), deposit, step.signal)
              step.signal.throwIfAborted()
              // Without its signature nobody could look this order up again.
              return signed.signature ? signed : invalid()
            },
            async ({ bytes }): Promise<Result> => {
              step.sent()
              const body = {
                orderType: 'single',
                depositRequestId: deposit.requestId,
                depositSignedTx: toBase64(bytes),
                userPubkey: address,
                inputMint,
                inputAmount: amount,
                outputMint,
                triggerMint: assets[symbol].mint,
                triggerCondition: buy ? 'below' : 'above',
                triggerPriceUsd: mark,
                expiresAt: expires,
              }
              try {
                const made = await insist(() => call<Input>('POST', '/orders/price', body))
                id = typeof made.id === 'string' ? made.id : ''
                return { status: 'Success', signature: String(made.txSignature) }
              } catch (e) {
                if (!refused(e)) throw e
                return { status: 'Refused', why: (e as HttpError).message }
              }
            },
          )
          const size = Number(amount) / 10 ** (buy ? 6 : assets[symbol].decimals)
          const held = buy ? size : size * shares
          return { id, symbol, buy, amount: held, limit: mark, expires, state: 'open' as const }
        },
        sent,
        cancel,
      )
    },

    async move({ id }: LimitOrder, limit: number) {
      const body = { orderType: 'single', triggerPriceUsd: limit }
      await call('PATCH', '/orders/price/' + id, body).catch(reason)
    },

    // The first step ends the order, and the second brings the money back. Asking again after an
    // interruption picks up where it stopped.
    cancel({ id }: LimitOrder, { asking, sent, cancel }: Steps) {
      return attempt(
        async (step) => {
          const withdrawal = await signIn(step.signal, asking)
            .then(() => patient(() => call<Input>('POST', '/orders/price/cancel/' + id)))
            .then(toSign)
            .catch(reason)
          step.signal.throwIfAborted()
          asking('approve')
          const { bytes } = await inTime(
            signOrder(connection, withdrawal, true),
            withdrawal,
            step.signal,
          )
          step.sent()
          const body = { signedTransaction: toBase64(bytes), cancelRequestId: withdrawal.requestId }
          await insist(() => call('POST', '/orders/price/confirm-cancel/' + id, body)).catch(reason)
        },
        sent,
        cancel,
      )
    },
  }
}
export type LimitDesk = ReturnType<typeof limitDesk>
