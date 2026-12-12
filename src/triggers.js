import { getBase58Decoder } from '@solana/codecs-strings'
import { api } from './execution.js'
import { assets, usdc } from './assets.js'

const call = (path, data, token) => api({ op: 'trigger', path, data }, token)
export async function authorize(connection, active) {
  const { wallet, account } = connection
  const walletPubkey = account.address
  if (connection.auth?.until > Date.now() + 30000) return connection.auth.token
  const signer = wallet.features['solana:signMessage']
  if (!signer) throw Error('This wallet cannot verify ownership. Choose a wallet with message signing.')
  const type = 'message'
  const { challenge } = await call('auth/challenge', { walletPubkey, type })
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
  const result = await call('auth/verify', {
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
export function termsFor(order, taker) {
  const { inputMint, outputMint, amount, symbol, buy, target, dollars, mark } = order
  if (dollars < 10) throw Error('Price triggers start at $10.')
  if (!Number.isFinite(target) || target <= 0 || (buy ? target >= mark : target <= mark))
    throw Error(
      buy ? 'Choose a price below the current market.' : 'Choose a price above the current market.',
    )
  return {
    orderType: 'single',
    userPubkey: taker,
    inputMint,
    outputMint,
    inputAmount: amount,
    triggerMint: assets[symbol].mint,
    triggerCondition: buy ? 'below' : 'above',
    triggerPriceUsd: target,
    slippageBps: 50,
    expiresAt: Date.now() + 7 * 86400000,
  }
}
export async function createTrigger(connection, order, active) {
  const taker = connection.account.address
  const terms = termsFor(order, taker)
  const token = await authorize(connection, active)
  const get = (path) => call(path, undefined, token)
  const vault = await get('vault').catch((e) => {
    if (e.status === 404) return get('vault/register')
    throw e
  })
  const { inputMint, outputMint, amount } = order
  const d = await call(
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
    op: 'price',
    terms,
    taker,
    requestId: d.requestId,
    transaction: d.transaction,
    expires: Date.now() + 30000,
    token,
  }
}
export async function activeOrders(connection, active) {
  const token = await authorize(connection, active)
  const { orders } = await call('orders/history?state=active&limit=100', undefined, token)
  return orders.flatMap((o) => {
    const symbol = Object.keys(assets).find((s) => assets[s].mint === o.triggerMint)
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
export async function cancelTrigger(connection, order, active) {
  const token = await authorize(connection, active)
  const orderId = order.orderId
  const d = await call('orders/price/cancel/' + orderId, {}, token)
  if (d.id !== orderId || !d.transaction || !d.requestId) throw Error('Could not verify withdrawal.')
  return {
    op: 'cancel',
    orderId,
    taker: connection.account.address,
    requestId: d.requestId,
    transaction: d.transaction,
    expires: Date.now() + 30000,
    token,
  }
}
