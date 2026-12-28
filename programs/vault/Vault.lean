import Vault.Owner
import Vault.Swap

/-! # The trading vault. See README.md for what it protects against and what it does not. -/

namespace Vault

open LeanSVM

namespace Tag
abbrev approve : UInt8 := 0
abbrev revoke : UInt8 := 1
abbrev withdraw : UInt8 := 2
abbrev close : UInt8 := 3
abbrev swap : UInt8 := 4
abbrev list : UInt8 := 5
end Tag

/-- The instruction has exactly the accounts and data it needs. -/
@[inline] def requireShape (count len accounts size : UInt64) : SolanaM Unit := do
  SolanaM.require (count == accounts) Error.wrongAccounts
  SolanaM.require (len == size) Err.invalidInstructionData

def entrypoint (mem : Memory) : SolanaM Unit := do
  let count ← loadU64 mem 0
  SolanaM.require (count ≤ Memory.maxAccounts) Error.wrongAccounts
  let accountsEnd ← mem.index (mem + 8) 0 count
  let len ← loadU64 accountsEnd 0
  let data := accountsEnd + 8
  let programId := data + len
  let infos ← stackAlloc infosSize
  let tag ← loadU8 data 0
  if tag == Tag.swap then
    SolanaM.require (swapAccounts < count) Error.wrongAccounts
    SolanaM.require (swapSize < len) Err.invalidInstructionData
    swap mem infos data len count
  else if tag == Tag.approve then
    requireShape count len approveAccounts approveSize
    approve mem infos data programId
  else if tag == Tag.revoke then
    requireShape count len revokeAccounts revokeSize
    revoke mem programId
  else if tag == Tag.withdraw then
    SolanaM.require (withdrawAccounts ≤ count) Error.wrongAccounts
    SolanaM.require (len == withdrawSize) Err.invalidInstructionData
    withdraw mem infos data programId count
  else if tag == Tag.close then
    requireShape count len closeAccounts closeSize
    close mem programId
  else if tag == Tag.list then
    requireShape count len listAccounts listSize
    list mem infos data programId
  else
    SolanaM.fail Error.unknownInstruction

end Vault
