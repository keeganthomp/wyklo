import type { Taker } from './wallet.ts'

const api = 'https://api.jup.ag/swap/v2/'
// A cent or two. Jupiter's own choice can cost ten times that on a small SOL order.
export const maxPriorityFee = 200_000

// Where to ask Jupiter for a price, and for a transaction once a wallet is there to sign it.
export function orderUrl(
  pair: { inputMint: string; outputMint: string; amount: string },
  taker?: Taker,
  payer?: string,
) {
  const { inputMint, outputMint, amount } = pair
  // A market maker has to sign after the wallet does. That is slower, and wallets warn about it.
  const params = new URLSearchParams({ inputMint, outputMint, amount, excludeRouters: 'jupiterz' })
  if (taker) {
    params.set('taker', taker.address)
    params.set('broadcastFeeType', 'maxCap')
    params.set('priorityFeeLamports', String(maxPriorityFee))
    // Some of Jupiter's routes still answer with version 0, which every wallet can sign.
    if (taker.signsV1) params.set('maxSupportedTransactionVersion', '1')
  }
  if (payer) {
    params.set('payer', payer)
    // It hands its programs whoever pays the fee, and Wyklo's fee wallet must never be handed on.
    params.set('excludeDexes', 'Manifest')
  }
  return api + 'order?' + params
}
