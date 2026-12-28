import Vault.Memory
import Vault.Config

/-!
# What a vault stores

One account per owner, at the address derived from the owner's key. The vault's tokens are in the standard
token accounts of that address, so only this program can move them.
-/

namespace Vault

open LeanSVM

abbrev vaultSize : UInt64 := 121

/-! Byte offsets into the account's data. Times are Unix seconds, amounts millionths of a USDC. -/
namespace Field
abbrev owner : UInt64 := 0
/-- All zero, which no one can sign for, when trading is off. -/
abbrev tradingKey : UInt64 := 32
abbrev expiresAt : UInt64 := 64
abbrev lossCap : UInt64 := 72
abbrev volumeCap : UInt64 := 80
abbrev lossLeft : UInt64 := 88
abbrev volumeLeft : UInt64 := 96
abbrev refilledAt : UInt64 := 104
/-! When the last two prices used were published. These have four bytes, which is enough until 2106. -/
abbrev tokenPricedAt : UInt64 := 112
abbrev usdcPricedAt : UInt64 := 116
abbrev bump : UInt64 := 120
end Field

/-- Where a field of `acc` is in memory. -/
@[inline] def field (acc : AccountView) (offset : UInt64) : Ptr :=
  acc.dataPtr + offset

/-- `vault` is a vault, and the key it stores at `offset` signed.

Only this program can write to an account it owns. Anyone can hand it one of their own, but only while that is all
zero, and no one can sign as the zero key. -/
@[noinline] def requireVault (vault signer : AccountView) (offset : UInt64) (programId : Ptr) : SolanaM Unit := do
  SolanaM.require (← pubkeyEq vault.ownerPtr programId) Error.notAVault
  SolanaM.require ((← vault.dataLen) == vaultSize) Error.notAVault
  SolanaM.require (← signer.isSigner) Error.notAuthorized
  SolanaM.require (← pubkeyEq signer.keyPtr (field vault offset)) Error.notAuthorized

/-- The instruction now running is the transaction's own, where a wallet shows it.

A program can pass a signature it was given on to other programs, so any app the owner signs a transaction for could
hide a call to the vault inside its own. This also means an owner that is itself a program, such as a multisig,
cannot use the instructions that need this.

Solana lists the transaction's instructions in a system account: a count, an offset for each, the instructions,
then the running one's index. Each instruction starts with its account count and 33 bytes per account, then its
program. -/
@[noinline] def requireDirectCall (instructions : AccountView) (programId : Ptr) : SolanaM Unit := do
  SolanaM.require (← keyIs instructions.keyPtr instructionsSysvar) Error.wrongAccounts
  let list := instructions.dataPtr
  let index ← loadU16 list ((← instructions.dataLen) - 2)
  let start := list + (← loadU16 list (2 + index.toUInt64 * 2)).toUInt64
  let accounts ← loadU16 start 0
  SolanaM.require (← pubkeyEq (start + 2 + accounts.toUInt64 * 33) programId) Error.calledByProgram

/-- Solana's clock, in Unix seconds. -/
@[noinline] def unixTime : SolanaM UInt64 := do
  let clock ← stackAlloc 40
  SolanaM.require ((← getClock clock) == 0) Err.unsupportedSysvar
  loadU64 clock 32

end Vault
