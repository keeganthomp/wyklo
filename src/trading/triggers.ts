import type { Connection } from './wallet.ts'
import { type Order, type ActiveTrigger, triggerSlippageBps, triggerLifetimeDays } from './contracts.ts'
import { getBase58Decoder } from '@solana/codecs-strings'
import { api } from './execution.ts'
import { symbols, assets, baseUnits, usdc } from '../market/assets.ts'

interface TriggerHistory {
  id: string
  triggerMint: string
  inputMint: string
  outputMint: string
  userPubkey: string
  orderType: string
  initialInputAmount: string
  triggerPriceUsd: number
  orderState: string
}
interface Draft {
  transaction: string
  requestId: string
}
interface Vault {
  vaultPubkey: string
  userPubkey: string
}
type Active = () => boolean
const call = <T>(path: string, data?: object, token?: string) =>
  api<T>({ op: 'trigger', path, data }, token)
async function authorize(connection: Connection, active: Active) {
  const { wallet, account } = connection
  const walletPubkey = account.address
  if (connection.auth && connection.auth.until > Date.now() + 30000) return connection.auth.token
  const signer = wallet.features['solana:signMessage']
  if (!signer) throw Error('This wallet cannot verify ownership. Choose a wallet with message signing.')
  const type = 'message'
  const { challenge } = await call<{ challenge: string }>('auth/challenge', { walletPubkey, type })
  if (!active() || !wallet.accounts.includes(account)) throw Error('Wallet changed.')
  if (
    typeof challenge !== 'string' ||
    !challenge.startsWith(
      'Sign this message to authenticate with Jupiter that you are the owner of ' + walletPubkey + '.',
    ) ||
    challenge.length > 512
  )
    throw Error('Unexpected verification message.')
  const message = new TextEncoder().encode(challenge)
  const [{ signature }] = await signer.signMessage({ account, message })
  if (!active() || !wallet.accounts.includes(account)) throw Error('Wallet changed.')
  const result = await call<{ accessToken: string; expiresAt: string }>('auth/verify', {
    type,
    walletPubkey,
    signature: getBase58Decoder().decode(signature),
    authMode: 'access_refresh',
  })
  if (!result.accessToken || !active() || !wallet.accounts.includes(account))
    throw Error('Could not verify this wallet.')
  connection.auth = { token: result.accessToken, until: Date.parse(result.expiresAt) }
  return connection.auth.token
}
export const minTrigger = 10
export function triggerTarget({ symbol, buy, target, dollars, mark }: Order, text?: string) {
  if (!Number.isFinite(dollars) || dollars < minTrigger)
    throw Error('Price triggers start at $' + minTrigger + '.')
  if (target === undefined || target <= 0 || !Number.isFinite(target))
    throw Error('Enter a positive target price.')
  const digits = assets[symbol].digits
  if (!Number.isSafeInteger(Math.round(target * 10 ** digits))) throw Error('Target price is too large.')
  const displayed = target.toFixed(digits)
  // The typed price, review and submitted trigger must agree, even for sub-cent assets.
  if (
    Number(displayed) !== target ||
    (text !== undefined && baseUnits(text, digits) !== baseUnits(displayed, digits))
  )
    throw Error('Use up to ' + digits + ' decimal places.')
  if (!(mark > 0 && Number.isFinite(mark))) throw Error('Waiting for a fresh dollar price. Try again.')
  if (buy ? target >= mark : target <= mark)
    throw Error(
      buy ? 'Choose a price below the current market.' : 'Choose a price above the current market.',
    )
  return target
}
export function termsFor(order: Order, taker: string) {
  const { inputMint, outputMint, amount, symbol, buy } = order
  const target = triggerTarget(order)
  return {
    orderType: 'single',
    userPubkey: taker,
    inputMint,
    outputMint,
    inputAmount: amount,
    triggerMint: assets[symbol].mint,
    triggerCondition: buy ? 'below' : 'above',
    triggerPriceUsd: target,
    slippageBps: triggerSlippageBps,
    expiresAt: Date.now() + triggerLifetimeDays * 86400000,
  }
}
export async function createTrigger(connection: Connection, order: Order, active: Active) {
  const taker = connection.account.address
  const terms = termsFor(order, taker)
  const token = await authorize(connection, active)
  const get = (path: string) => call<Vault>(path, undefined, token)
  const vault = await get('vault').catch((e) => {
    if (e.status === 404) return get('vault/register')
    throw e
  })
  const { inputMint, outputMint, amount } = order
  const d = await call<Draft & { receiverAddress: string; amount: string; mint: string }>(
    'deposit/craft',
    { inputMint, outputMint, userAddress: taker, amount, orderType: 'price', orderSubType: 'single' },
    token,
  )
  if (
    !vault.vaultPubkey ||
    vault.userPubkey !== taker ||
    d.receiverAddress !== vault.vaultPubkey ||
    d.amount !== amount ||
    d.mint !== inputMint ||
    !d.requestId ||
    !d.transaction
  )
    throw Error('Deposit details changed. Nothing sent.')
  return {
    op: 'price' as const,
    terms,
    taker,
    requestId: d.requestId,
    transaction: d.transaction,
    expires: Date.now() + 30000,
    token,
  }
}
export async function activeOrders(connection: Connection, active: Active) {
  const token = await authorize(connection, active)
  const { orders } = await call<{ orders: TriggerHistory[] }>(
    'orders/history?state=active&limit=100',
    undefined,
    token,
  )
  return orders.flatMap((o) => {
    const symbol = symbols.find((s) => assets[s].mint === o.triggerMint)
    const buy = o.inputMint === usdc
    if (
      !symbol ||
      o.orderType !== 'single' ||
      o.userPubkey !== connection.account.address ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(o.id) ||
      (buy ? o.outputMint !== o.triggerMint : o.inputMint !== o.triggerMint || o.outputMint !== usdc)
    )
      return []
    const target = Number(o.triggerPriceUsd)
    return [
      {
        symbol,
        buy,
        target,
        orderId: o.id,
        dollars: Number(o.initialInputAmount) * (buy ? 1e-6 : target / 10 ** assets[symbol].decimals),
        state: ['pending', 'open', 'executing', 'pending_withdraw'].includes(o.orderState)
          ? o.orderState
          : 'active',
      },
    ]
  })
}
export async function cancelTrigger(connection: Connection, order: ActiveTrigger, active: Active) {
  const token = await authorize(connection, active)
  const orderId = order.orderId
  const d = await call<Draft & { id: string }>('orders/price/cancel/' + orderId, {}, token)
  if (d.id !== orderId || !d.transaction || !d.requestId) throw Error('Could not verify withdrawal.')
  return {
    op: 'cancel' as const,
    orderId,
    taker: connection.account.address,
    requestId: d.requestId,
    transaction: d.transaction,
    expires: Date.now() + 30000,
    token,
  }
}
