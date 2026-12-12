import type { WalletAccount, WalletWithFeatures } from '@wallet-standard/base'
import type { StandardConnectFeature, StandardEventsFeature } from '@wallet-standard/features'
import type {
  SolanaSignTransactionFeature,
  SolanaSignMessageFeature,
} from '@solana/wallet-standard-features'
import type { Signable } from './contracts.ts'
import { getSignatureFromTransaction, getTransactionDecoder } from '@solana/transactions'

export type TradingWallet = WalletWithFeatures<
  StandardConnectFeature &
    SolanaSignTransactionFeature &
    Partial<StandardEventsFeature & SolanaSignMessageFeature>
>
export interface Connection {
  wallet: TradingWallet
  account: WalletAccount
  auth?: { token: string; until: number }
}
export const signing = 'solana:signTransaction'
const decoder = getTransactionDecoder()
const expired = () => Error('Price expired. Refresh to review a new price.')

export async function signOrder(wallet: TradingWallet, account: WalletAccount, quote: Signable) {
  if (Date.now() >= quote.expires) throw expired()
  if (account.address !== quote.taker || !wallet.accounts.includes(account))
    throw Error('Wallet changed. Connect again.')
  const transaction = Uint8Array.from(atob(quote.transaction), (c) => c.charCodeAt(0))
  const before = decoder.decode(transaction)
  const signer = account.address as keyof typeof before.signatures
  if (before.signatures[signer] !== null) throw Error('Unexpected signer. Nothing sent.')
  const [signed] = await wallet.features[signing].signTransaction({
    account,
    chain: 'solana:mainnet',
    transaction: transaction.slice(),
  })
  const bytes = signed.signedTransaction
  const after = decoder.decode(bytes)
  if (
    !after.signatures[signer] ||
    before.messageBytes.length !== after.messageBytes.length ||
    before.messageBytes.some((v, i) => v !== after.messageBytes[i])
  )
    throw Error('Order changed. Nothing sent.')
  if (Date.now() >= quote.expires) throw expired()
  if (!wallet.accounts.includes(account)) throw Error('Wallet changed. Nothing sent.')
  // Sponsored orders may still need the fee payer's signature.
  const signature = Object.values(after.signatures)[0] ? getSignatureFromTransaction(after) : undefined
  return { bytes, signature }
}
