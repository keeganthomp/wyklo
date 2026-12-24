import Vault.Token

/-!
# Calling the exchange

The route comes from whoever holds the trading key, so treat it as hostile. The exchange gets one signature,
from the swap authority, which holds tokens only while a trade runs.
-/

namespace Vault

open LeanSVM

/-- `acc` is a token account the swap authority owns. -/
@[noinline] private def isEscrow (acc swapAuthority : AccountView) : SolanaM Bool := do
  if !(← keyIs acc.ownerPtr tokenProgram) then return false
  if (← acc.dataLen) != TokenField.size then return false
  pubkeyEq (field acc TokenField.owner) swapAuthority.keyPtr

/-- Hand accounts `i` up to `count` to the exchange, writing them from `metas` and `infos` on.

Refuses an account that signed the transaction, which keeps the fee payer and the owner's wallet out of the
exchange's reach. Refuses the vault too. And refuses the program that creates standard token accounts, or the
exchange could create an escrow this vault has yet to use and give it away in one go.

Notes which accounts are the swap authority's own, for `checkEscrows`. -/
def writeRoute (i count metas infos : UInt64) (vault swapAuthority : AccountView) : SolanaM Unit := do
  if h : i < count then
    let acc ← account i
    SolanaM.require (!(← acc.isSigner)) Error.badRoute
    SolanaM.require (acc != vault) Error.badRoute
    SolanaM.require (!(← keyIs acc.keyPtr associatedTokenProgram)) Error.badRoute
    storeU8 (Heap.escrows + i) 0 (if ← isEscrow acc swapAuthority then 1 else 0)
    -- Never writable: with its signature, the exchange could give the swap authority to another program.
    if acc == swapAuthority then CPI.writeMeta metas acc 0 1
    else CPI.writeMeta metas acc (← rawLoadU8 (acc + ABI.accIsWritableOffset)) 0
    CPI.writeAccountInfo infos acc
    writeRoute (i + 1) count (metas + 16) (infos + 56) vault swapAuthority
  else
    return ()
termination_by count.toNat - i.toNat
decreasing_by
  have := UInt64.lt_iff_toNat_lt.mp h
  have := count.toNat_lt
  rw [UInt64.toNat_add, UInt64.toNat_one]
  omega

/-- Every token account of the swap authority that the exchange was given is still its alone. It could sign for
them all, and one left in someone else's hands would be there to take from in a later trade. -/
def checkEscrows (i count : UInt64) (swapAuthority : AccountView) : SolanaM Unit := do
  if h : i < count then
    if (← loadU8 (Heap.escrows + i) 0) == 1 then requireSoleControl (← account i) swapAuthority.keyPtr
    checkEscrows (i + 1) count swapAuthority
  else
    return ()
termination_by count.toNat - i.toNat
decreasing_by
  have := UInt64.lt_iff_toNat_lt.mp h
  have := count.toNat_lt
  rw [UInt64.toNat_add, UInt64.toNat_one]
  omega

/-- Call `program` with accounts `first` up to `count` and the given data, signed by the swap authority. -/
@[inline] def callExchange (program vault swapAuthority : AccountView) (first count data dataLen : UInt64) :
    SolanaM Unit := do
  writeRoute first count Heap.callMetas Heap.callInfos vault swapAuthority
  CPI.writeInstruction Heap.call program.keyPtr Heap.callMetas (count - first) data dataLen
  let buf ← stackAlloc 72
  let seeds := buf + 8
  let signers := buf + 56
  storeU32 buf 0 swapTag
  storeU8 buf 4 (← vault.readDataU8 Field.swapBump)
  storeU64 seeds 0 buf
  storeU64 seeds 8 4
  storeU64 seeds 16 vault.keyPtr
  storeU64 seeds 24 32
  storeU64 seeds 32 (buf + 4)
  storeU64 seeds 40 1
  storeU64 signers 0 seeds
  storeU64 signers 8 3
  let result ← sysInvokeSignedC Heap.call Heap.callInfos (count - first) signers 1
  SolanaM.require (result == 0) result
  checkEscrows first count swapAuthority

end Vault
