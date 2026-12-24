import Vault.Caller
import Vault.Token

/-!
# Getting money out

These need the owner's signature and nothing else: no price, no exchange and no limit can block them. They pay
only the owner, so a tampered page cannot send a withdrawal to someone else.
-/

namespace Vault

open LeanSVM

abbrev withdrawAccounts : UInt64 := 7
abbrev withdrawSize : UInt64 := 9

/-- Send up to `amount` of any token to a token account the owner holds. Asking for more than there is sends
everything, so a trade landing first cannot make a withdrawal fail.

Accounts: owner (signer), vault, source (writable), mint, destination (writable), token program,
Instructions sysvar.
Data: tag, `amount`. -/
@[noinline] def withdraw (data programId : Ptr) : SolanaM Unit := do
  let owner ← account 0
  let vault ← account 1
  requireVault vault programId
  requireAuthority vault owner Field.owner
  requireDirectCall (← account 6) programId
  let source ← account 2
  let mint ← account 3
  let destination ← account 4
  let program ← account 5
  CPI.checkTokenOr2022Prog program
  Kit.requireOwner source program.keyPtr Error.badTokenAccount
  Kit.requireOwner destination program.keyPtr Error.badTokenAccount
  SolanaM.require (TokenField.size ≤ (← source.dataLen)) Error.badTokenAccount
  SolanaM.require (TokenField.size ≤ (← destination.dataLen)) Error.badTokenAccount
  SolanaM.require (← pubkeyEq (field destination TokenField.owner) owner.keyPtr) Error.badTokenAccount
  let asked ← loadU64 data 1
  let held ← balance source
  transferSigned program source mint destination vault (if asked ≤ held then asked else held)
    vaultTag (field vault Field.owner) (← vault.readDataU8 Field.vaultBump)

abbrev withdrawSolAccounts : UInt64 := 3
abbrev withdrawSolSize : UInt64 := 9

/-- Return SOL sent to the vault's own address, which is not a token account. Solana refuses to leave the vault
below its rent. The check here stops the one amount it would allow, all of it, which would erase the vault.

Accounts: owner (signer, writable), vault (writable), Instructions sysvar. Data: tag, `lamports`. -/
@[noinline] def withdrawSol (data programId : Ptr) : SolanaM Unit := do
  let owner ← account 0
  let vault ← account 1
  requireVault vault programId
  requireAuthority vault owner Field.owner
  requireDirectCall (← account 2) programId
  let lamports ← loadU64 data 1
  SolanaM.require (lamports < (← vault.lamports)) Err.insufficientFunds
  Kit.moveLamports vault owner lamports

end Vault
