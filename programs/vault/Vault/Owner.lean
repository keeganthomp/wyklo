import Vault.Token

/-!
# What the owner can do

The owner approves a trading key, takes money out and closes the vault. All three must be called directly, and money
only ever goes to the owner, so neither another app nor a tampered page can send it to someone else.
-/

namespace Vault

open LeanSVM

abbrev approveAccounts : UInt64 := 4
abbrev approveSize : UInt64 := 58

/-- Create the owner's vault. Its address must already hold its rent, which Solana enforces when the transaction
ends, so this never moves anyone's SOL. -/
@[inline] def openVault (mem : Memory) (infos : Ptr) (vault owner : AccountView) (bump programId : Ptr) : SolanaM Unit := do
  -- An account that signed is somebody's own, and they would keep its key. Solana signs for a derived one.
  SolanaM.require (!(← vault.isSigner)) Error.wrongAddress
  mem.signAsVault owner.keyPtr bump
  writeKey mem.program zeroKey -- the System program
  storeU32 mem.data 0 13 -- create an account that may already hold SOL
  storeU64 mem.data 4 0
  storeU64 mem.data 12 vaultSize
  pubkeyCopy (mem.data + 20) programId
  mem.pass infos 0 vault 1 1
  mem.call infos mem.program 1 mem.data 52
  pubkeyCopy (field vault Field.owner) owner.keyPtr
  vault.writeDataU8 Field.bump (← loadU8 bump 0)

/-- Let a key trade until `expiresAt`, within limits that start full. Replaces any earlier key, and opens the vault
the first time.

Accounts: owner (signer), vault (writable), Instructions sysvar, System program.
Data: tag, trading key, then `expiresAt`, `lossCap`, `volumeCap` and the vault's bump. -/
@[noinline] def approve (mem : Memory) (infos data programId : Ptr) : SolanaM Unit := do
  let owner ← mem.account 0
  let vault ← mem.account 1
  requireDirectCall (← mem.account 2) programId
  if !(← pubkeyEq vault.ownerPtr programId) then openVault mem infos vault owner (data + 57) programId
  requireVault vault owner Field.owner programId
  let tradingKey := data + 1
  -- The exchange gets the trading key's signature, and must never get the owner's.
  SolanaM.require (!(← pubkeyEq tradingKey owner.keyPtr)) Error.badLimits
  let now ← unixTime
  let expiresAt ← loadU64 data 33
  SolanaM.require (now < expiresAt && expiresAt ≤ now + maxSessionSeconds) Error.badLimits
  let lossCap ← loadU64 data 41
  let volumeCap ← loadU64 data 49
  SolanaM.require (lossCap ≤ maxLossCap && volumeCap ≤ maxVolumeCap) Error.badLimits
  pubkeyCopy (field vault Field.tradingKey) tradingKey
  vault.writeDataU64 Field.expiresAt expiresAt
  vault.writeDataU64 Field.lossCap lossCap
  vault.writeDataU64 Field.volumeCap volumeCap
  vault.writeDataU64 Field.lossLeft lossCap
  vault.writeDataU64 Field.volumeLeft volumeCap
  vault.writeDataU64 Field.refilledAt now

abbrev revokeAccounts : UInt64 := 2
abbrev revokeSize : UInt64 := 1

/-- Turn trading off. The trading key can do this too, so logging out needs no wallet popup.

Accounts: owner or trading key (signer), vault (writable). Data: tag. -/
@[noinline] def revoke (mem : Memory) (programId : Ptr) : SolanaM Unit := do
  let signer ← mem.account 0
  let vault ← mem.account 1
  let isOwner ← pubkeyEq signer.keyPtr (field vault Field.owner)
  requireVault vault signer (if isOwner then Field.owner else Field.tradingKey) programId
  writeKey (field vault Field.tradingKey) zeroKey

abbrev withdrawAccounts : UInt64 := 7
abbrev withdrawSize : UInt64 := 10
/-- Ask for this much to empty a token account and close it, which returns its rent. -/
abbrev everything : UInt64 := 0xffffffffffffffff

/-- Send up to `amount` of any token to a token account the owner holds. Asking for more than there is sends
all of it, so a trade landing first cannot make a withdrawal fail.

This needs nothing but the owner's signature: no price, no exchange, no limit, not even an open vault.

Accounts: owner (signer, writable), vault, Instructions sysvar, source (writable), mint, destination (writable),
token program.
Data: tag, `amount`, the vault's bump. -/
@[noinline] def withdraw (mem : Memory) (infos data programId : Ptr) : SolanaM Unit := do
  let owner ← mem.account 0
  let vault ← mem.account 1
  requireDirectCall (← mem.account 2) programId
  SolanaM.require (← owner.isSigner) Error.notAuthorized
  let source ← mem.account 3
  let mint ← mem.account 4
  let destination ← mem.account 5
  let program ← mem.account 6
  CPI.checkTokenOr2022Prog program
  SolanaM.require (← pubkeyEq (field destination TokenField.owner) owner.keyPtr) Error.badTokenAccount
  let amount ← loadU64 data 1
  let most ← source.readDataU64 TokenField.amount
  mem.signAsVault owner.keyPtr (data + 9)
  storeU8 mem.data 0 TokenTag.transferChecked
  storeU64 mem.data 1 (if amount ≤ most then amount else most)
  storeU8 mem.data 9 (← mint.readDataU8 TokenField.mintDecimals)
  mem.pass infos 0 source 1 0
  mem.pass infos 1 mint 0 0
  mem.pass infos 2 destination 1 0
  mem.pass infos 3 vault 0 1
  mem.call infos program.keyPtr 4 mem.data 10
  if amount == everything then
    storeU8 mem.data 0 TokenTag.closeAccount
    mem.pass infos 1 owner 1 0
    mem.pass infos 2 vault 0 1
    mem.call infos program.keyPtr 3 mem.data 1

abbrev closeAccounts : UInt64 := 3
abbrev closeSize : UInt64 := 1

/-- Close the vault and send all its SOL to the owner. Any tokens stay where they are and can still be withdrawn, and
approving a key opens it again.

Accounts: owner (signer, writable), vault (writable), Instructions sysvar. Data: tag. -/
@[noinline] def close (mem : Memory) (programId : Ptr) : SolanaM Unit := do
  let owner ← mem.account 0
  let vault ← mem.account 1
  requireDirectCall (← mem.account 2) programId
  requireVault vault owner Field.owner programId
  owner.setLamports ((← owner.lamports) + (← vault.lamports))
  vault.setLamports 0
  storeU64 vault ABI.accDataLenOffset 0
  writeKey vault.ownerPtr zeroKey -- the System program

end Vault
