import Vault.Accounts

/-!
# An exchange that does whatever it is told

Tests load this at the real exchange's address, and it stands in for Jupiter on devnet. Its data is a list of calls to make with the accounts and
signature the vault gave it, so a test can write any attack a dishonest exchange could try, or an honest trade.

Each call: program index, account count, data length, then an index and flags (1 writable, 2 signer) per
account, then the data. It also signs for its own pool, derived from "pool", 32 zero bytes and a bump that
comes first in the data.
-/

namespace HostileExchange

open LeanSVM Vault

private def writeAccounts (entry : Ptr) (left metas infos : UInt64) : SolanaM Unit := do
  if h : left = 0 then return ()
  else
    let acc ← account (← loadU8 entry 0).toUInt64
    let flags ← loadU8 entry 1
    CPI.writeMeta metas acc (flags &&& 1) (if 2 ≤ flags then 1 else 0)
    CPI.writeAccountInfo infos acc
    writeAccounts (entry + 2) (left - 1) (metas + 16) (infos + 56)
termination_by left.toNat
decreasing_by
  have : left.toNat ≠ 0 := fun z => h (UInt64.toNat_inj.mp z)
  rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega)), UInt64.toNat_one]
  omega

@[noinline] private def call (op signers : Ptr) (accounts data dataLen : UInt64) : SolanaM Unit := do
  let program ← account (← loadU8 op 0).toUInt64
  writeAccounts (op + 3) accounts Heap.callMetas Heap.callInfos
  CPI.writeInstruction Heap.call program.keyPtr Heap.callMetas accounts data dataLen
  let result ← sysInvokeSignedC Heap.call Heap.callInfos accounts signers 1
  SolanaM.require (result == 0) result

private def calls (op stop signers fuel : UInt64) : SolanaM Unit := do
  if h : fuel = 0 then return ()
  else if stop ≤ op then return ()
  else
    let accounts := (← loadU8 op 1).toUInt64
    let dataLen := (← loadU8 op 2).toUInt64
    let data := op + 3 + accounts * 2
    call op signers accounts data dataLen
    calls (data + dataLen) stop signers (fuel - 1)
termination_by fuel.toNat
decreasing_by
  have : fuel.toNat ≠ 0 := fun z => h (UInt64.toNat_inj.mp z)
  rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega)), UInt64.toNat_one]
  omega

def entrypoint (input : Ptr) : SolanaM Unit := do
  let accountsEnd ← indexAccounts (input + 8) 0 (← loadU64 input 0)
  let len ← loadU64 accountsEnd 0
  let data := accountsEnd + 8
  let buf ← stackAlloc 104
  storeU32 buf 0 0x6c6f6f70 -- "pool"
  storeU8 buf 4 (← loadU8 data 0)
  storeU64 buf 8 0
  storeU64 buf 16 0
  storeU64 buf 24 0
  storeU64 buf 32 0
  storeU64 buf 40 buf
  storeU64 buf 48 4
  storeU64 buf 56 (buf + 8)
  storeU64 buf 64 32
  storeU64 buf 72 (buf + 4)
  storeU64 buf 80 1
  storeU64 buf 88 (buf + 40)
  storeU64 buf 96 3
  calls (data + 1) (data + len) (buf + 88) 16

end HostileExchange
