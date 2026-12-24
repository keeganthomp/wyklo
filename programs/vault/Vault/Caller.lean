import Vault.State
import Vault.Config

/-!
# Who called

A program can pass a signature it was given on to other programs. So any app the owner signs a transaction for
could hide a call to the vault inside its own. The owner's instructions must instead stand in the transaction
themselves, where a wallet shows them.

This also means an owner that is itself a program, such as a multisig, cannot use them.
-/

namespace Vault

open LeanSVM

/-- The instruction now running in the transaction is this program's own. Solana lists the transaction's
instructions in a system account: a count, an offset for each, the instructions, then the running one's index.
Each instruction starts with its account count and 33 bytes per account, then its program. -/
@[noinline] def requireDirectCall (instructions : AccountView) (programId : Ptr) : SolanaM Unit := do
  SolanaM.require (← keyIs instructions.keyPtr instructionsSysvar) Error.wrongAccounts
  let list := instructions.dataPtr
  let index ← loadU16 list ((← instructions.dataLen) - 2)
  let start := list + (← loadU16 list (2 + index.toUInt64 * 2)).toUInt64
  let accounts ← loadU16 start 0
  SolanaM.require (← pubkeyEq (start + 2 + accounts.toUInt64 * 33) programId) Error.calledByProgram

end Vault
