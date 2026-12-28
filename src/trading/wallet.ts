import type { WalletAccount, WalletWithFeatures } from '@wallet-standard/base'
import type {
  StandardConnectFeature,
  StandardDisconnectFeature,
  StandardEventsFeature,
} from '@wallet-standard/features'
import type {
  SolanaSignMessageFeature,
  SolanaSignTransactionFeature,
} from '@solana/wallet-standard-features'
import { getSignatureFromTransaction, getTransactionDecoder } from '@solana/transactions'
import { getWallets } from '@wallet-standard/app'
import { fromBase64, sameBytes } from '../shared/bytes.ts'
import { read, save } from '../shared/storage.ts'
import { Stopped } from './attempt.ts'
import { isAddress, type Signable, type Signed } from './contracts.ts'
import { coverFee } from './execution.ts'

export type TradingWallet = WalletWithFeatures<
  StandardConnectFeature &
    SolanaSignTransactionFeature &
    Partial<StandardEventsFeature & StandardDisconnectFeature & SolanaSignMessageFeature>
>
export interface Connection {
  wallet: TradingWallet
  account: WalletAccount
}
// Whose order it is, and whether their wallet can read Solana's newest transactions.
export interface Taker {
  readonly address: string
  readonly signsV1: boolean
  // Whether to ask Wyklo to pay this wallet's network fees.
  readonly covered?: boolean
}
export const signing = 'solana:signTransaction'
export const signsV1 = (wallet: TradingWallet) =>
  !!wallet.features[signing].supportedTransactionVersions?.includes(1)
export const needsV1 = 'Update this wallet or use another.'

const mainnet = 'solana:mainnet'
const usable = (account: WalletAccount) =>
  account.chains.includes(mainnet) && account.features.includes(signing) && isAddress(account.address)

// The one wallet this tab trades from. Any app that follows the Wallet Standard can be it.
export function walletLink(changed: () => void, covered = false) {
  let current: (Connection & { taker: Taker }) | undefined
  let unsubscribe: (() => void) | undefined

  function use(wallet: TradingWallet, account?: WalletAccount) {
    const taker = account && {
      address: account.address,
      signsV1: signsV1(wallet),
      ...(covered && { covered }),
    }
    current = taker && { wallet, account, taker }
  }
  function drop() {
    unsubscribe?.()
    current = unsubscribe = undefined
    save('wallet', '')
  }
  const candidates = () =>
    getWallets()
      .get()
      .filter(
        (w): w is TradingWallet =>
          w.chains.includes(mainnet) && signing in w.features && 'standard:connect' in w.features,
      )
  // When silent, only a wallet that already knows Wyklo connects, and it asks nothing.
  async function connect(wallet: TradingWallet, silent = false) {
    const { accounts } = await wallet.features['standard:connect'].connect({ silent })
    const account = accounts.find(usable)
    if (!account) throw Error('No account')
    unsubscribe?.()
    use(wallet, account)
    // Follow the person when they switch accounts in the wallet itself.
    unsubscribe = wallet.features['standard:events']?.on('change', ({ accounts: now }) => {
      if (!now) return
      const before = current?.account.address
      use(wallet, now.find((a) => a.address === before && usable(a)) ?? now.find(usable))
      if (current?.account.address !== before) changed()
    })
    save('wallet', wallet.name)
    changed()
  }
  return {
    candidates,
    connect,
    // Pick up where the last visit left off.
    async reconnect() {
      const name = read('wallet', '')
      const wallet = name && candidates().find((w) => w.name === name)
      if (wallet && !current) await connect(wallet, true).catch(() => {})
    },
    disconnect() {
      const leave = current?.wallet.features['standard:disconnect']
      drop()
      changed()
      void leave?.disconnect().catch(() => {})
    },
    get current() {
      return current
    },
  }
}

const decoder = getTransactionDecoder()
const expired = () => new Stopped('failed', 'That took too long, so it expired.')
const changedWallet = () => new Stopped('failed', 'The wallet changed. Try again.')

// Prove who is asking, with words instead of a transaction. It can't move money.
export async function signMessage({ wallet, account }: Connection, text: string) {
  const feature = wallet.features['solana:signMessage']
  if (!feature) throw new Stopped('failed', 'This wallet can’t sign in for limit orders.')
  const message = new TextEncoder().encode(text)
  const [{ signature }] = await feature.signMessage({ account, message })
  return signature
}

// `shared` allows other signers. Money on its way back is signed for by whoever holds it too.
export async function signOrder(
  { wallet, account }: Connection,
  quote: Signable,
  shared = false,
): Promise<Signed & { adapted: boolean }> {
  const connected = () => wallet.accounts.some((a) => a.address === account.address)
  if (Date.now() >= quote.signBy) throw expired()
  if (account.address !== quote.taker || !connected()) throw changedWallet()
  const transaction = fromBase64(quote.transaction)
  const before = decoder.decode(transaction)
  const signer = account.address as keyof typeof before.signatures
  // Wyklo signs after the wallet does, and only when it covers the fee.
  const signers = Object.keys(before.signatures).length
  if (before.signatures[signer] !== null || (!shared && signers !== (quote.cover ? 2 : 1)))
    throw new Stopped('failed', 'Unexpected signer.')
  const [signed] = await wallet.features[signing].signTransaction({
    account,
    chain: mainnet,
    transaction: transaction.slice(),
  })
  const bytes = signed.signedTransaction
  const after = decoder.decode(bytes)
  if (!after.signatures[signer]) throw new Stopped('failed', "The wallet didn't sign the order.")
  if (Date.now() >= quote.signBy) throw expired()
  if (!connected()) throw changedWallet()
  // Some wallets add checks of their own. The server compares the two before it sends anything.
  const adapted = !sameBytes(before.messageBytes, after.messageBytes)
  if (!quote.cover) {
    // The first signature names a transaction, and may be another signer's.
    const named = Object.values(after.signatures)[0]
    return { bytes, signature: named ? getSignatureFromTransaction(after) : '', adapted }
  }
  // Whoever pays the fee names the transaction, so its signature is only known once Wyklo has signed.
  const result = await coverFee(quote, { bytes, signature: '', adapted })
  if (!('transaction' in result))
    throw new Stopped(
      'failed',
      result.status === 'Changed'
        ? 'The wallet changed the trade.'
        : 'Wyklo couldn’t cover the fee. Try again.',
    )
  const paid = fromBase64(result.transaction)
  return { bytes: paid, signature: getSignatureFromTransaction(decoder.decode(paid)), adapted }
}
