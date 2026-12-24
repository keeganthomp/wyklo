// Decides which transactions Wyklo pays the network fee for, then has Kora sign and send them.
//
// Free means someone will try to waste it. A transaction is paid for only if it is one trade of a real size
// (or one log out), signed by a key that vault already approved. Kora counts them per vault, so nobody can use
// up another vault's share.
import {
  address,
  decompileTransactionMessage,
  fetchEncodedAccount,
  getAddressDecoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getTransactionDecoder,
  verifySignature,
  type Address,
  type GetAccountInfoApi,
  type Rpc,
  type Signature,
} from '@solana/kit'
import type { KoraClient } from '@solana/kora'

// From programs/vault: instruction tags, a vault's size and where it keeps its trading key.
const revokeTag = 1
const swapTag = 4
const vaultSize = 177
const tradingKeyOffset = 32

// One USDC. A buy must spend it and a sale must ask for it, and Kora simulates the trade, so it is real.
const minimumTrade = 1000000n

export interface Sponsor {
  kora: KoraClient
  rpc: Rpc<GetAccountInfoApi>
  vaultProgram: Address
  feeWallet: Address
  // True the first time it is given an id. Every server must share it, and it must remember for five minutes.
  claim: (id: string) => Promise<boolean>
}

// Why Wyklo won't pay for a transaction. Safe to show to whoever sent it.
export class Refused extends Error {}

function require(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Refused(reason)
}

// Send a base64 transaction that the trading key has signed. Returns its signature once it is on its way.
export async function sponsor(
  { kora, rpc, vaultProgram, feeWallet, claim }: Sponsor,
  transaction: string,
): Promise<Signature> {
  const { feePayer, instructions, messageBytes, signatures } = decode(transaction)
  require(feePayer === feeWallet, 'The fee wallet must pay the fee')
  require(instructions.length === 1, 'Send one instruction')
  const [{ programAddress, accounts = [], data = new Uint8Array() }] = instructions
  require(programAddress === vaultProgram, 'Only vault instructions are free')
  require(accounts.every((account) => account.address !== feeWallet), 'The fee wallet only pays the fee')
  require(isTrade(data) ||
    (data[0] === revokeTag && data.length === 1), 'Only trades and log out are free')

  const [signer, vault] = accounts
  require(signer && vault, 'Missing accounts')
  const signature = signatures[signer.address]
  require(signature, 'The trading key must sign')
  const key = await getPublicKeyFromAddress(signer.address)
  require(await verifySignature(key, signature, messageBytes), 'The trading key must sign')

  const account = await fetchEncodedAccount(rpc, vault.address)
  require(account.exists && account.programAddress === vaultProgram, 'Not a vault')
  require(account.data.length === vaultSize, 'Not a vault')
  require(getAddressDecoder().decode(account.data, tradingKeyOffset) ===
    signer.address, 'Another device took over.')

  // Anyone can copy a trade from the chain and send it here again. Simulating it still works until its blockhash
  // expires, so without this each copy would use up one of the vault's free trades.
  const id = Buffer.from(await crypto.subtle.digest('SHA-256', new Uint8Array(messageBytes))).toString(
    'base64url',
  )
  require(await claim(id), 'Already sent')

  const sent = await kora.signAndSendTransaction({
    transaction,
    signer_key: feeWallet,
    respond_after: 'sent',
    user_id: vault.address,
  })
  return sent.signature as Signature
}

function decode(transaction: string) {
  try {
    const { messageBytes, signatures } = getTransactionDecoder().decode(
      getBase64Encoder().encode(transaction),
    )
    const message = getCompiledTransactionMessageDecoder().decode(messageBytes)
    if (message.version !== 1) throw new Refused('Use a version 1 transaction')
    const { feePayer, instructions } = decompileTransactionMessage(message)
    return { feePayer: address(feePayer.address), instructions, messageBytes, signatures }
  } catch (error) {
    throw error instanceof Refused ? error : new Refused('Not a transaction')
  }
}

// A swap's data starts with its tag, side, market, amount to sell and least to receive.
function isTrade(
  data: ArrayLike<number> & { buffer: ArrayBufferLike; byteOffset: number; byteLength: number },
) {
  if (data[0] !== swapTag || data.length < 19) return false
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const selling = data[1] === 1
  return view.getBigUint64(selling ? 11 : 3, true) >= minimumTrade
}
