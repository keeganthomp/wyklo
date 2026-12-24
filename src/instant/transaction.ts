import type { Address } from '@solana/addresses'
import { AccountRole, type Instruction } from '@solana/instructions'
import {
  partiallySignTransactionMessageWithSigners,
  setTransactionMessageFeePayerSigner,
  type KeyPairSigner,
} from '@solana/signers'
import {
  appendTransactionMessageInstructions,
  createTransactionMessage,
  setTransactionMessageConfig,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/transaction-messages'
import { getTransactionEncoder } from '@solana/transactions'

export interface Options {
  /** Kora only pays for version 1. Wallets are surer to know version 0. */
  version?: 0 | 1 | 'legacy'
  priorityFee?: bigint
  feePayer: Address
  latest: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0]
}

/** Build a transaction and sign it with `signers`. Anyone else who must sign is left blank. */
export async function buildTransaction(
  instructions: Instruction[],
  signers: KeyPairSigner[],
  { version = 1, priorityFee = 5_000n, feePayer, latest }: Options,
) {
  const known = new Map(signers.map((signer) => [signer.address, signer]))
  const signed = instructions.map((instruction) => ({
    ...instruction,
    accounts: instruction.accounts?.map((account) => {
      const signer = known.get(account.address)
      return signer && account.role >= AccountRole.READONLY_SIGNER ? { ...account, signer } : account
    }),
  }))
  const finish = <T extends ReturnType<typeof createTransactionMessage>>(message: T) => {
    const payer = known.get(feePayer)
    const paid = payer
      ? setTransactionMessageFeePayerSigner(payer, message)
      : setTransactionMessageFeePayer(feePayer, message)
    return partiallySignTransactionMessageWithSigners(
      appendTransactionMessageInstructions(
        signed as Instruction[],
        setTransactionMessageLifetimeUsingBlockhash(latest, paid),
      ),
    )
  }
  // Version 1 has no defaults: a limit left out is zero, and the transaction fails.
  const config = {
    computeUnitLimit: 600_000,
    loadedAccountsDataSizeLimit: 2 ** 25,
    priorityFeeLamports: priorityFee,
  }
  const transaction = await (version === 1
    ? finish(setTransactionMessageConfig(config, createTransactionMessage({ version: 1 })))
    : finish(createTransactionMessage({ version })))
  return new Uint8Array(getTransactionEncoder().encode(transaction))
}
