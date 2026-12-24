import Vault.State
import Vault.Config

/-! # Token accounts and transfers -/

namespace Vault

open LeanSVM

/-! Offsets into a token account and a mint. -/
namespace TokenField
abbrev mint : UInt64 := 0
abbrev owner : UInt64 := 32
abbrev amount : UInt64 := 64
abbrev delegateTag : UInt64 := 72
abbrev state : UInt64 := 108
abbrev closeAuthorityTag : UInt64 := 129
abbrev size : UInt64 := 165
abbrev mintDecimals : UInt64 := 44
abbrev mintSize : UInt64 := 82
end TokenField

abbrev initialized : UInt8 := 1

@[inline] def balance (acc : AccountView) : SolanaM UInt64 :=
  acc.readDataU64 TokenField.amount

/-- A token account that only `authority` can spend from: no one else is approved to move or close it. -/
@[noinline] def requireSoleControl (acc : AccountView) (authority : Ptr) : SolanaM Unit := do
  SolanaM.require (← keyIs acc.ownerPtr tokenProgram) Error.badTokenAccount
  SolanaM.require ((← acc.dataLen) == TokenField.size) Error.badTokenAccount
  SolanaM.require (← pubkeyEq (field acc TokenField.owner) authority) Error.badTokenAccount
  SolanaM.require ((← acc.readDataU8 TokenField.state) == initialized) Error.badTokenAccount
  SolanaM.require ((← acc.readDataU32 TokenField.delegateTag) == 0) Error.badTokenAccount
  SolanaM.require ((← acc.readDataU32 TokenField.closeAuthorityTag) == 0) Error.badTokenAccount

/-- `requireSoleControl`, for a token account of `mint`. -/
@[inline] def requireTokenAccount (acc : AccountView) (mint : Key) (authority : Ptr) : SolanaM Unit := do
  requireSoleControl acc authority
  SolanaM.require (← keyIs (field acc TokenField.mint) mint) Error.badTokenAccount

/-- Move `amount`, signed by the address derived from `tag`, `seed` and `bump`. The token program checks that
the address owns `source` and that both accounts hold `mint`. -/
@[inline] def transferSigned (program source mint destination authority : AccountView) (amount : UInt64)
    (tag : UInt32) (seed : Ptr) (bump : UInt8) : SolanaM Unit := do
  SolanaM.require (TokenField.mintSize ≤ (← mint.dataLen)) Error.badTokenAccount
  CPI.tokenTransferCheckedSigned program source mint destination authority amount
    (← mint.readDataU8 TokenField.mintDecimals) tag seed bump

/-- Count SOL sent straight to a wrapped SOL account. Done before a trade, or the exchange could do it
halfway through and the vault's own SOL would look like proceeds. -/
@[noinline] def syncNative (program acc : AccountView) : SolanaM Unit := do
  let buf ← stackAlloc 120
  let metas := buf + 40
  let infos := buf + 56
  let data := buf + 112
  storeU8 data 0 17
  CPI.writeMeta metas acc 1 0
  CPI.writeAccountInfo infos acc
  CPI.writeInstruction buf program.keyPtr metas 1 data 1
  let result ← sysInvokeSignedC buf infos 1 0 0
  SolanaM.require (result == 0) result

end Vault
