import Vault.Address
import Vault.Token

namespace Vault

open LeanSVM

abbrev createAccounts : UInt64 := 8
abbrev createSize : UInt64 := 7

/-- Open the owner's vault. Trading starts off.

The four token accounts must already exist at their standard addresses. The vault's address must already hold
its rent, which Solana enforces when the transaction ends. So this never moves anyone's SOL.

Accounts: owner (signer), vault (writable), swap authority, vault USDC, vault SOL, swap USDC, swap SOL, System.
Data: tag, then the bumps of the vault, the swap authority and the four token accounts in that order. -/
@[noinline] def create (data : Ptr) (programId : Ptr) : SolanaM Unit := do
  let owner ← account 0
  let vault ← account 1
  let swapAuthority ← account 2
  let vaultUsdc ← account 3
  let vaultSol ← account 4
  let swapUsdc ← account 5
  let swapSol ← account 6
  let system ← account 7
  Kit.requireSigner owner Error.notAuthorized
  CPI.checkSystemProg system
  let vaultBump ← loadU8 data 1
  let swapBump ← loadU8 data 2
  requireDerived vault owner.keyPtr programId vaultTag vaultBump
  requireDerived swapAuthority vault.keyPtr programId swapTag swapBump
  requireAssociated vaultUsdc vault.keyPtr usdcMint (← loadU8 data 3)
  requireAssociated vaultSol vault.keyPtr solMint (← loadU8 data 4)
  requireAssociated swapUsdc swapAuthority.keyPtr usdcMint (← loadU8 data 5)
  requireAssociated swapSol swapAuthority.keyPtr solMint (← loadU8 data 6)
  requireTokenAccount vaultUsdc usdcMint vault.keyPtr
  requireTokenAccount vaultSol solMint vault.keyPtr
  requireTokenAccount swapUsdc usdcMint swapAuthority.keyPtr
  requireTokenAccount swapSol solMint swapAuthority.keyPtr
  -- The System program refuses an address already in use, so a vault cannot be opened twice.
  CPI.systemAllocateSigned system vault vaultSize vaultTag owner.keyPtr vaultBump
  CPI.systemAssignSigned system vault programId vaultTag owner.keyPtr vaultBump
  -- New account data is zeroed. Every field not set here stays zero, which allows no trading.
  vault.writeDataU64 Field.magic vaultMagic
  pubkeyCopy (field vault Field.owner) owner.keyPtr
  pubkeyCopy (field vault Field.swapAuthority) swapAuthority.keyPtr
  pubkeyCopy (field vault Field.vaultUsdc) vaultUsdc.keyPtr
  pubkeyCopy (field vault Field.vaultSol) vaultSol.keyPtr
  pubkeyCopy (field vault Field.swapUsdc) swapUsdc.keyPtr
  pubkeyCopy (field vault Field.swapSol) swapSol.keyPtr
  vault.writeDataU64 Field.vaultBump vaultBump.toUInt64
  vault.writeDataU64 Field.swapBump swapBump.toUInt64

end Vault
