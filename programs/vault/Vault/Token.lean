import Vault.Call

/-! # Token accounts -/

namespace Vault

open LeanSVM

/-! Offsets into a token account and a mint. -/
namespace TokenField
abbrev owner : UInt64 := 32
abbrev amount : UInt64 := 64
abbrev delegateTag : UInt64 := 72
abbrev state : UInt64 := 108
abbrev closeAuthorityTag : UInt64 := 129
abbrev size : UInt64 := 165
abbrev mintDecimals : UInt64 := 44
end TokenField

/-! The token programs' instructions. -/
namespace TokenTag
abbrev approve : UInt8 := 4
abbrev closeAccount : UInt8 := 9
abbrev transferChecked : UInt8 := 12
end TokenTag

/-- `acc` is the standard account of `owner` for `asset`, so a trade cannot put tokens where the owner would not look
for them. Its address is the SHA-256 of these bytes. -/
@[noinline] def requireAssociated (acc owner : AccountView) (asset : UInt64) (bump : UInt8) : SolanaM Unit := do
  let buf ← stackAlloc 200
  pubkeyCopy buf owner.keyPtr
  writeKey (buf + 32) tokenProgram
  writeKey (buf + 64) (mint asset)
  storeU8 buf 96 bump
  writeKey (buf + 97) associatedTokenProgram
  storeU64 buf 129 0x446d6172676f7250 -- "ProgramD"
  storeU64 buf 137 0x6441646576697265 -- "erivedAd"
  storeU32 buf 145 0x73657264 -- "dres"
  storeU8 buf 149 0x73 -- "s"
  storeU64 buf 152 buf
  storeU64 buf 160 150
  SolanaM.require ((← sha256 (buf + 152) 1 (buf + 168)) == 0) Error.wrongAddress
  SolanaM.require (← pubkeyEq acc.keyPtr (buf + 168)) Error.wrongAddress

/-- A token account that only `owner` can spend from: no one else is approved to move or close it. -/
@[noinline] def requireSoleControl (acc owner : AccountView) : SolanaM Unit := do
  SolanaM.require (← keyIs acc.ownerPtr tokenProgram) Error.badTokenAccount
  SolanaM.require ((← acc.dataLen) == TokenField.size) Error.badTokenAccount
  SolanaM.require (← pubkeyEq (field acc TokenField.owner) owner.keyPtr) Error.badTokenAccount
  SolanaM.require ((← acc.readDataU8 TokenField.state) == 1) Error.badTokenAccount -- initialized, not frozen
  SolanaM.require ((← acc.readDataU32 TokenField.delegateTag) == 0) Error.badTokenAccount
  SolanaM.require ((← acc.readDataU32 TokenField.closeAuthorityTag) == 0) Error.badTokenAccount

end Vault
