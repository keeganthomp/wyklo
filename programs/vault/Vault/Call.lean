import Vault.State

/-!
# Calling other programs

Every call is built the same way: `pass` its accounts, write its data, then `call`. The vault signs
only for calls to the System program and the token programs, never for a call to the exchange.
-/

namespace Vault

open LeanSVM

/-- Room for describing every account of a call. It is on the stack, where the compiler checks each description. -/
abbrev infosSize : UInt64 := 3584 -- 56 bytes for each of 64

/-- Make `acc` account `i` of the next call. -/
@[inline] def Memory.pass (mem : Memory) (infos : Ptr) (i : UInt64) (acc : AccountView) (writable signer : UInt8) :
    SolanaM Unit := do
  CPI.writeMeta (mem.metas + (i &&& 63) * 16) acc writable signer
  CPI.writeAccountInfo (infos + (i &&& 63) * 56) acc

/-- Make the call described at `header`, with the first `count` accounts passed. `signers` is 1 if the vault signs too,
as set by `signAsVault`. -/
@[inline] def Memory.invoke (mem : Memory) (infos : Ptr) (count signers : UInt64) : SolanaM Unit := do
  -- Solana ends the transaction if the call fails, so `result` should always be 0.
  let result ← sysInvokeSignedC mem.header infos count (mem.seeds + 32) signers
  SolanaM.require (result == 0) result

/-- Call the program whose address is at `program` with the `len` bytes at `data`, signed by the vault. -/
@[inline] def Memory.call (mem : Memory) (infos program : Ptr) (count data len : UInt64) : SolanaM Unit := do
  CPI.writeInstruction mem.header program mem.metas count data len
  mem.invoke infos count 1

/-- Sign as the vault of the owner whose key is at `owner`, with the bump at `bump`. Solana derives the address from
these, so no other owner's vault can ever be signed for. -/
@[inline] def Memory.signAsVault (mem : Memory) (owner bump : Ptr) : SolanaM Unit := do
  let _ ← CPI.writePdaSignerSeeds2 mem.seeds owner 32 bump 1

/-- Create `acc` with `size` bytes for this program, at an address the signature just set up is for. The address must
already hold its rent, which Solana enforces when the transaction ends, so this never moves anyone's SOL. -/
@[inline] def Memory.create (mem : Memory) (infos : Ptr) (acc : AccountView) (size : UInt64) (programId : Ptr) :
    SolanaM Unit := do
  -- An account that signed is somebody's own, and they would keep its key. Solana signs for a derived one.
  SolanaM.require (!(← acc.isSigner)) Error.wrongAddress
  writeKey mem.program zeroKey -- the System program
  storeU32 mem.data 0 13 -- create an account that may already hold SOL
  storeU64 mem.data 4 0
  storeU64 mem.data 12 size
  pubkeyCopy (mem.data + 20) programId
  mem.pass infos 0 acc 1 1
  mem.call infos mem.program 1 mem.data 52
  -- The System program always does this. Checking means the proofs need not take its word.
  SolanaM.require ((← acc.dataLen) == size) Error.wrongAddress

end Vault
