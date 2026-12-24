import Vault.Address

namespace Vault

open LeanSVM

abbrev createAccounts : UInt64 := 4
abbrev createSize : UInt64 := 3

/-- Open the owner's vault. Trading starts off.

The vault's address must already hold its rent, which Solana enforces when the transaction ends. So this never
moves anyone's SOL. Its token accounts are the standard ones, which anyone can create at any time.

Accounts: owner (signer), vault (writable), swap authority, System.
Data: tag, then the bumps of the vault and the swap authority. -/
@[noinline] def create (data : Ptr) (programId : Ptr) : SolanaM Unit := do
  let owner ← account 0
  let vault ← account 1
  let swapAuthority ← account 2
  let system ← account 3
  Kit.requireSigner owner Error.notAuthorized
  CPI.checkSystemProg system
  let vaultBump ← loadU8 data 1
  let swapBump ← loadU8 data 2
  requireDerived vault owner.keyPtr programId vaultTag vaultBump
  requireDerived swapAuthority vault.keyPtr programId swapTag swapBump
  -- The System program refuses an address already in use, so a vault cannot be opened twice.
  CPI.systemAllocateSigned system vault vaultSize vaultTag owner.keyPtr vaultBump
  CPI.systemAssignSigned system vault programId vaultTag owner.keyPtr vaultBump
  -- New account data is zeroed. Every field not set here stays zero, which allows no trading.
  vault.writeDataU64 Field.magic vaultMagic
  pubkeyCopy (field vault Field.owner) owner.keyPtr
  pubkeyCopy (field vault Field.swapAuthority) swapAuthority.keyPtr
  vault.writeDataU64 Field.vaultBump vaultBump.toUInt64
  vault.writeDataU64 Field.swapBump swapBump.toUInt64

end Vault
