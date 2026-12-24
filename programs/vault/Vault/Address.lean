import Vault.State
import Vault.Config

/-!
# Derived addresses

Hashing is what makes these checks safe. Asking Solana to sign for an address is not enough: it also accepts an
ordinary account whose holder signed the transaction, who would then keep a key to the vault.
-/

namespace Vault

open LeanSVM

/-- "ProgramDerivedAddress", which ends every derived address's hash. -/
@[inline] private def writeMarker (p : Ptr) : SolanaM Unit := do
  storeU64 p 0 0x446d6172676f7250 -- "ProgramD"
  storeU64 p 8 0x6441646576697265 -- "erivedAd"
  storeU32 p 16 0x73657264 -- "dres"
  storeU8 p 20 0x73 -- "s"

/-- `acc` is at the SHA-256 of the `len` bytes at `bytes`. -/
@[noinline] private def requireHash (acc : AccountView) (bytes : Ptr) (len : UInt64) : SolanaM Unit := do
  let buf ← stackAlloc 48
  storeU64 buf 0 bytes
  storeU64 buf 8 len
  SolanaM.require ((← sha256 buf 1 (buf + 16)) == 0) Error.wrongAddress
  Kit.requireKey acc (buf + 16) Error.wrongAddress

/-- `acc` is this program's address for `tag`, `seed` and `bump`. -/
@[noinline] def requireDerived (acc : AccountView) (seed programId : Ptr) (tag : UInt32) (bump : UInt8) :
    SolanaM Unit := do
  let buf ← stackAlloc 96
  storeU32 buf 0 tag
  pubkeyCopy (buf + 4) seed
  storeU8 buf 36 bump
  pubkeyCopy (buf + 37) programId
  writeMarker (buf + 69)
  requireHash acc buf 90

/-- `acc` is the standard token account of `owner` for `mint`. -/
@[inline] def requireAssociated (acc : AccountView) (owner : Ptr) (mint : Key) (bump : UInt8) :
    SolanaM Unit := do
  let buf ← stackAlloc 152
  pubkeyCopy buf owner
  writeKey (buf + 32) tokenProgram
  writeKey (buf + 64) mint
  storeU8 buf 96 bump
  writeKey (buf + 97) associatedTokenProgram
  writeMarker (buf + 129)
  requireHash acc buf 150

end Vault
