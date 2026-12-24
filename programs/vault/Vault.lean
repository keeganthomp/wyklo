import Vault.Instructions.Create
import Vault.Instructions.Swap
import Vault.Instructions.TradingKey
import Vault.Instructions.Withdraw

/-! # The trading vault. See README.md for what it protects against and what it does not. -/

namespace Vault

open LeanSVM

namespace Tag
abbrev create : UInt8 := 0
abbrev approveTradingKey : UInt8 := 1
abbrev revokeTradingKey : UInt8 := 2
abbrev withdraw : UInt8 := 3
abbrev withdrawSol : UInt8 := 4
abbrev swap : UInt8 := 5
end Tag

/-- The instruction has exactly the accounts and data it needs. -/
@[inline] private def requireShape (count len accounts size : UInt64) : SolanaM Unit := do
  SolanaM.require (count == accounts) Error.wrongAccounts
  SolanaM.require (len == size) Err.invalidInstructionData

def entrypoint (input : Ptr) : SolanaM Unit := do
  let count ← loadU64 input 0
  SolanaM.require (count ≤ maxAccounts) Error.wrongAccounts
  let accountsEnd ← indexAccounts (input + 8) 0 count
  let len ← loadU64 accountsEnd 0
  let data := accountsEnd + 8
  let programId := data + len
  SolanaM.require (0 < len) Err.invalidInstructionData
  let tag ← loadU8 data 0
  if tag == Tag.swap then
    SolanaM.require (swapAccounts < count) Error.wrongAccounts
    SolanaM.require (swapSize < len) Err.invalidInstructionData
    swap data len count programId
  else if tag == Tag.withdraw then
    requireShape count len withdrawAccounts withdrawSize
    withdraw data programId
  else if tag == Tag.revokeTradingKey then
    requireShape count len revokeAccounts revokeSize
    revokeTradingKey programId
  else if tag == Tag.approveTradingKey then
    requireShape count len approveAccounts approveSize
    approveTradingKey data programId
  else if tag == Tag.withdrawSol then
    requireShape count len withdrawSolAccounts withdrawSolSize
    withdrawSol data programId
  else if tag == Tag.create then
    requireShape count len createAccounts createSize
    create data programId
  else
    SolanaM.fail Error.unknownInstruction

end Vault
