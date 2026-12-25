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
  priorityFee?: bigint
  computeUnitLimit?: number
  feePayer: Address
  latest: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0]
}

// Build a version 1 transaction and sign it with `signers`. Anyone else who must sign is left blank.
export async function buildTransaction(
  instructions: Instruction[],
  signers: KeyPairSigner[],
  { priorityFee = 5000n, computeUnitLimit = 600000, feePayer, latest }: Options,
) {
  const known = new Map(signers.map((signer) => [signer.address, signer]))
  const signed = instructions.map((instruction) => ({
    ...instruction,
    accounts: instruction.accounts?.map((account) => {
      const signer = known.get(account.address)
      return signer && account.role >= AccountRole.READONLY_SIGNER ? { ...account, signer } : account
    }),
  }))
  // There are no defaults: a limit left out is zero, and the transaction fails.
  const config = {
    computeUnitLimit,
    loadedAccountsDataSizeLimit: 2 ** 25,
    priorityFeeLamports: priorityFee,
  }
  const message = setTransactionMessageConfig(config, createTransactionMessage({ version: 1 }))
  const payer = known.get(feePayer)
  const paid = payer
    ? setTransactionMessageFeePayerSigner(payer, message)
    : setTransactionMessageFeePayer(feePayer, message)
  const transaction = await partiallySignTransactionMessageWithSigners(
    appendTransactionMessageInstructions(
      signed as Instruction[],
      setTransactionMessageLifetimeUsingBlockhash(latest, paid),
    ),
  )
  return new Uint8Array(getTransactionEncoder().encode(transaction))
}
