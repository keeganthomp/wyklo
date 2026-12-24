import Vault.Call

/-!
# An exchange that does whatever it is told

Tests load this at the real exchange's address, and it stands in for Jupiter on devnet. Its data is a list of calls to
make with the accounts and signature the vault gave it, so a test can write any attack a dishonest exchange could
try, or an honest trade.

Each call: program index, account count, data length, then an index and flags (1 writable, 2 signer) per
account, then the data. It also signs for its own pool, derived from "pool", 32 zero bytes and a bump that
comes first in the data.
-/

namespace HostileExchange

open LeanSVM Vault

/-- Where the pool's signature is, past everything the vault keeps in scratch space. -/
@[inline] private def pool (mem : Memory) : Ptr := mem.scratch 0x1500

/-- As many accounts as one call can list. -/
private abbrev room : UInt64 := 10

/-- Pass the accounts listed from `list` on, then make the call. Fills the room left with whatever comes next, since the
compiler wants to see every account described. The call itself says how many it uses. -/
private def callWith (mem : Memory) (infos list : Ptr) (i : UInt64) : SolanaM Unit := do
  if h : i < room then
    let acc ← mem.account ((← loadU8 (list + i * 2) 0) &&& 63).toUInt64
    let flags ← loadU8 (list + i * 2) 1
    mem.pass infos i acc (flags &&& 1) (if 2 ≤ flags then 1 else 0)
    callWith mem infos list (i + 1)
  else
    let result ← sysInvokeSignedC mem.header infos room (pool mem + 88) 1
    SolanaM.require (result == 0) result
termination_by room.toNat - i.toNat
decreasing_by
  have := UInt64.lt_iff_toNat_lt.mp h
  have := room.toNat_lt
  rw [UInt64.toNat_add, UInt64.toNat_one]
  omega

@[noinline] private def call (mem : Memory) (op : Ptr) (accounts data dataLen : UInt64) : SolanaM Unit := do
  let infos ← stackAlloc 560
  let program ← mem.account (← loadU8 op 0).toUInt64
  CPI.writeInstruction mem.header program.keyPtr mem.metas accounts data dataLen
  callWith mem infos (op + 3) 0

private def calls (mem : Memory) (op stop fuel : UInt64) : SolanaM Unit := do
  if h : fuel = 0 then return ()
  else if stop ≤ op then return ()
  else
    let accounts := (← loadU8 op 1).toUInt64
    let dataLen := (← loadU8 op 2).toUInt64
    let data := op + 3 + accounts * 2
    call mem op accounts data dataLen
    calls mem (data + dataLen) stop (fuel - 1)
termination_by fuel.toNat
decreasing_by
  have : fuel.toNat ≠ 0 := fun z => h (UInt64.toNat_inj.mp z)
  rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by simp; omega)), UInt64.toNat_one]
  omega

def entrypoint (mem : Memory) : SolanaM Unit := do
  let accountsEnd ← mem.index (mem + 8) 0 (← loadU64 mem 0)
  let len ← loadU64 accountsEnd 0
  let data := accountsEnd + 8
  let buf := pool mem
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
  calls mem (data + 1) (data + len) 16

end HostileExchange
