import Vault.State

/-!
# Calling the exchange

The route comes from whoever holds the trading key, so treat it as hostile. The exchange gets one signature,
from the swap authority, which holds only the tokens being sold.
-/

namespace Vault

open LeanSVM

/-- Hand accounts `i` up to `count` to the exchange, writing them from `metas` and `infos` on.

Refuses an account that signed the transaction, which keeps the fee payer and the owner's wallet out of the
exchange's reach. Refuses the vault, and the escrow this trade does not use, since the swap authority owns it. -/
def writeRoute (i count metas infos : UInt64) (vault swapAuthority : AccountView) (otherEscrow : Ptr) :
    SolanaM Unit := do
  if h : i < count then
    let acc ← account i
    SolanaM.require (!(← acc.isSigner)) Error.badRoute
    SolanaM.require (acc != vault) Error.badRoute
    SolanaM.require (!(← pubkeyEq acc.keyPtr otherEscrow)) Error.badRoute
    -- Never writable: with its signature, the exchange could give the swap authority to another program.
    if acc == swapAuthority then CPI.writeMeta metas acc 0 1
    else CPI.writeMeta metas acc (← rawLoadU8 (acc + ABI.accIsWritableOffset)) 0
    CPI.writeAccountInfo infos acc
    writeRoute (i + 1) count (metas + 16) (infos + 56) vault swapAuthority otherEscrow
  else
    return ()
termination_by count.toNat - i.toNat
decreasing_by
  have := UInt64.lt_iff_toNat_lt.mp h
  have := count.toNat_lt
  rw [UInt64.toNat_add, UInt64.toNat_one]
  omega

/-- Call `program` with accounts `first` up to `count` and the given data, signed by the swap authority. -/
@[inline] def callExchange (program vault swapAuthority : AccountView) (otherEscrow : Ptr) (first count data
    dataLen : UInt64) : SolanaM Unit := do
  writeRoute first count Heap.callMetas Heap.callInfos vault swapAuthority otherEscrow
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

end Vault
