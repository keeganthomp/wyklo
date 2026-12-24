import Vault.Caller
import Vault.Limits

namespace Vault

open LeanSVM

abbrev approveAccounts : UInt64 := 3
abbrev approveSize : UInt64 := 73

/-- Let a key trade until `expiresAt`, within limits that start full. Replaces any earlier key.

Accounts: owner (signer), vault (writable), Instructions sysvar.
Data: tag, trading key, then `expiresAt`, `lossCap`, `lossPerSecond`, `volumeCap`, `volumePerSecond`. -/
@[noinline] def approveTradingKey (data programId : Ptr) : SolanaM Unit := do
  let owner ← account 0
  let vault ← account 1
  requireVault vault programId
  requireAuthority vault owner Field.owner
  requireDirectCall (← account 2) programId
  let tradingKey := data + 1
  -- The owner's own key would put withdrawals and trades behind one key in the browser.
  SolanaM.require (!(← pubkeyEq tradingKey owner.keyPtr)) Error.badLimits
  let now ← unixTime
  let expiresAt ← loadU64 data 33
  SolanaM.require (now < expiresAt) Error.badLimits
  SolanaM.require (expiresAt ≤ now + maxSessionSeconds) Error.badLimits
  let lossCap ← loadU64 data 41
  let lossPerSecond ← loadU64 data 49
  let volumeCap ← loadU64 data 57
  let volumePerSecond ← loadU64 data 65
  requireAllowance lossCap lossPerSecond maxLossCap
  requireAllowance volumeCap volumePerSecond maxVolumeCap
  pubkeyCopy (field vault Field.tradingKey) tradingKey
  vault.writeDataU64 Field.expiresAt expiresAt
  vault.writeDataU64 Field.lossCap lossCap
  vault.writeDataU64 Field.lossPerSecond lossPerSecond
  vault.writeDataU64 Field.volumeCap volumeCap
  vault.writeDataU64 Field.volumePerSecond volumePerSecond
  vault.writeDataU64 Field.lossLeft lossCap
  vault.writeDataU64 Field.volumeLeft volumeCap
  vault.writeDataU64 Field.refilledAt now

abbrev revokeAccounts : UInt64 := 2
abbrev revokeSize : UInt64 := 1

/-- Turn trading off. The trading key can do this too, so logging out needs no wallet popup.

Accounts: owner or trading key (signer), vault (writable). Data: tag. -/
@[noinline] def revokeTradingKey (programId : Ptr) : SolanaM Unit := do
  let signer ← account 0
  let vault ← account 1
  requireVault vault programId
  let isOwner ← pubkeyEq signer.keyPtr (field vault Field.owner)
  if isOwner then
    Kit.requireSigner signer Error.notAuthorized
  else
    requireAuthority vault signer Field.tradingKey
  clearTradingKey vault

end Vault
