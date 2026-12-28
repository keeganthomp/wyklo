import Vault.Errors

/-!
# Memory

Solana hands a program its accounts and data in one block, and gives it 32 KB of zeroed scratch space. Both are
reached from the block's address, so the compiler can check that no write lands anywhere else.

Solana stops a program that reads past the end of an account, and gives no useful reason. So a trade's accounts have
their size checked before anything in them is read.
-/

namespace Vault

open LeanSVM

/-- Where Solana put the instruction's accounts and data. -/
abbrev Memory := Ptr

namespace Memory

/-- As many accounts as a version 1 transaction holds. -/
abbrev maxAccounts : UInt64 := 64

/-- Scratch space, which starts 4 GB before the accounts. The first 16 bytes are left alone. -/
@[inline] def scratch (mem : Memory) (offset : UInt64) : Ptr :=
  mem - 0xfffffff0 + offset

/-! What is kept there: where each account is, then a call to another program. -/
@[inline] def table (mem : Memory) : Ptr := mem.scratch 0
@[inline] def header (mem : Memory) : Ptr := mem.scratch 0x100
@[inline] def seeds (mem : Memory) : Ptr := mem.scratch 0x130
@[inline] def program (mem : Memory) : Ptr := mem.scratch 0x160
@[inline] def data (mem : Memory) : Ptr := mem.scratch 0x180
@[inline] def metas (mem : Memory) : Ptr := mem.scratch 0x200

/-- The `i`th account. Callers check `i` against the number of accounts first. -/
@[inline] def account (mem : Memory) (i : UInt64) : SolanaM AccountView := do
  return mem + (← loadU32 (mem.table + i * 4) 0).toUInt64

/-- Note where accounts `i` up to `count` are, and return where they end. Callers check `count` against `maxAccounts`
first. Solana writes an account passed twice as a reference to its first appearance. The table resolves those, so one
account always has one address in memory and comparing pointers compares accounts. -/
def index (mem : Memory) (cursor : Ptr) (i count : UInt64) : SolanaM Ptr := do
  if h : i < count then
    let marker ← loadU8 cursor 0
    let entry := mem.table + (i &&& 63) * 4
    if marker == ABI.nonDupMarker then
      storeU32 entry 0 (cursor - mem).toUInt32
      -- After its data are 10 KB of room to grow, then the next account, at a multiple of 8.
      let len ← loadU64 cursor ABI.accDataLenOffset
      mem.index (cursor + ((len + ABI.accStrideRoundAdd) &&& ABI.align8Mask)) (i + 1) count
    else
      storeU32 entry 0 (← loadU32 (mem.table + marker.toUInt64 * 4) 0)
      mem.index (cursor + 8) (i + 1) count
  else
    return cursor
termination_by count.toNat - i.toNat
decreasing_by
  all_goals
    have := UInt64.lt_iff_toNat_lt.mp h
    have := count.toNat_lt
    rw [UInt64.toNat_add, UInt64.toNat_one]
    omega

end Memory

end Vault
