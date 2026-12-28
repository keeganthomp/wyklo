import type { Trading } from '../env.ts'
import { type Step, changedTrade, messages, stepsOf, tablesOf } from './guards.ts'
import {
  type Input,
  allow,
  decode,
  hash,
  jupiterKey,
  requireInput,
  requireSignature,
  tablesFrom,
  upstream,
} from './solana.ts'
import { assets, isTicker, usdc, validUnits } from '../../src/market/assets.ts'
import { sameBytes } from '../../src/shared/bytes.ts'
import { type Quote, isAddress } from '../../src/trading/contracts.ts'
import { maxPriorityFee, orderUrl } from '../../src/trading/jupiter.ts'
import { closedIn } from './regions.ts'

// Decides which orders Wyklo pays the network fee for.
//
// Anything free gets farmed, so it only ever pays for a transaction that Jupiter just made at this
// server's request, for a listed market and a real size. Kora counts them per wallet and signs.

// One dollar, in USDC's base units. The same as for vaults.
const minimumTrade = 1_000_000n
// The most one order may cost, in lamports. Kora has the same limit.
const maxCost = 1_100_000
// Long enough to approve and send.
const sealMs = 60_000

const associatedToken = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const system = '11111111111111111111111111111111'
const isTransfer = ({ data }: Step) =>
  data.length === 12 && data[0] === 2 && !data[1] && !data[2] && !data[3]

// How many token accounts a trade leaves open at the fee wallet's cost. Jupiter returns what it borrowed for
// wrapped SOL. Undefined if the trade touches the fee wallet in any other way, which could empty it.
function accountsLeft(steps: Step[], wallet: string, taker: string): number | undefined {
  let left = 0
  for (const step of steps) {
    const { program, accounts, data } = step
    const at = accounts.flatMap((account, i) => (account === wallet ? [i] : []))
    if (!at.length) continue
    if (at.length > 1) return undefined
    if (program === associatedToken && at[0] === 0 && accounts[2] === taker && !(data[0] > 1)) left++
    else if (program === system && isTransfer(step) && accounts[0] === taker && at[0] === 1) left--
    else return undefined
  }
  return Math.max(0, left)
}

// Whoever closes a token account keeps the deposit in it, so paying for one can pay people to open and close
// accounts. It never does when the trade itself costs them more in Jupiter's fee. Every other account comes out
// of a daily allowance.
function worthOpening({ feeBps = 0, rentFeeLamports = 0 }: Quote, dollars: number, solPrice = NaN) {
  return (rentFeeLamports * solPrice) / 1e9 < (dollars * feeBps) / 10_000
}

const sealText = async (message: ArrayLike<number>, taker: string, until: number, opens: boolean) =>
  ['cover', await hash(message), taker, until, opens].join()

// Jupiter's order with Wyklo paying the network fee, or null when this one isn't covered. The browser then asks
// Jupiter itself, and the wallet pays as usual.
export async function coveredOrder(env: Trading, body: Input) {
  const { sponsor, solPrice } = env
  const { taker, symbol, buy, amount, signsV1 } = body
  requireInput(isAddress(taker) && isTicker(symbol) && typeof buy === 'boolean' && validUnits(amount))
  allow(!env.barred(taker) && !closedIn(env.country).includes(symbol))
  if (!sponsor || (buy && BigInt(amount) < minimumTrade) || !(await sponsor.ready())) return null
  const [inputMint, outputMint] = buy ? [usdc, assets[symbol].mint] : [assets[symbol].mint, usdc]
  const url = orderUrl(
    { inputMint, outputMint, amount },
    { address: taker, signsV1: !!signsV1 },
    sponsor.wallet,
  )
  const quote = await upstream<Quote>(url, undefined, jupiterKey(env), 5000)
  const { transaction, signatureFeePayer, outAmount } = quote
  const dollars = buy ? amount : outAmount
  if (!transaction || signatureFeePayer !== sponsor.wallet || !validUnits(dollars)) return null
  if (BigInt(dollars) < minimumTrade) return null

  const { messageBytes, signatures } = decode(transaction)
  if (Object.keys(signatures).join() !== [sponsor.wallet, taker].join()) return null
  const message = messages.decode(messageBytes)
  const steps = stepsOf(message, await tablesOf([message], tablesFrom(env)))
  const left = accountsLeft(steps, sponsor.wallet, taker)
  if (left === undefined || left > 1 || (left && !quote.rentFeeLamports)) return null
  const opens = left > 0 && !worthOpening(quote, Number(dollars) / 1e6, solPrice)
  if (opens && !env.opens?.(taker)) return null
  const { signatureFeeLamports = NaN, prioritizationFeeLamports = NaN, rentFeeLamports = 0 } = quote
  const lamports = signatureFeeLamports + prioritizationFeeLamports + (left ? rentFeeLamports : 0)
  if (!(lamports <= maxCost)) return null
  const until = Date.now() + sealMs
  const seal = sponsor.seal(await sealText(messageBytes, taker, until, opens))
  return { ...quote, cover: { lamports, until, opens, seal } }
}

// Add Wyklo's signature to an order the wallet has signed. The browser sends it afterwards, so it knows the
// transaction's own signature before anything moves.
export async function coverFee(env: Trading, body: Input) {
  const { sponsor } = env
  const { taker, signedTransaction, transaction, until, opens, seal } = body
  requireInput(sponsor && isAddress(taker) && typeof until === 'number' && typeof seal === 'string')
  requireInput(typeof opens === 'boolean')
  allow(!env.barred(taker))
  const signed = decode(signedTransaction)
  const asked = transaction === undefined ? signed.messageBytes : decode(transaction).messageBytes
  requireInput(until > Date.now() && sponsor.sealed(await sealText(asked, taker, until, opens), seal))
  await requireSignature(signed, taker)
  if (transaction !== undefined) {
    const [before, after] = [asked, signed.messageBytes].map((bytes) => new Uint8Array(bytes))
    const reason = await changedTrade(before, after, tablesFrom(env), BigInt(maxPriorityFee))
    if (reason) {
      env.report?.('A wallet changed a covered trade: ' + reason)
      return { status: 'Changed' }
    }
  }
  // Someone may have used it up since the offer.
  if (opens && !env.opens?.(taker, true)) return { status: 'Refused' }
  try {
    const paid = await sponsor.sign(signedTransaction as string, taker)
    // Kora must have added its signature and nothing else.
    if (sameBytes(decode(paid).messageBytes, signed.messageBytes)) return { transaction: paid }
  } catch {
    // Kora's own errors stay here. They can name addresses and settings.
  }
  env.report?.('Kora would not cover an order')
  return { status: 'Refused' }
}
