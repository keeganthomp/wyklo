import Vault.Errors

/-!
# The accounts of an instruction

Solana writes an account passed twice as a short reference to its first appearance. The table below resolves
those, so one account always has one address in memory and comparing pointers compares accounts.
-/

namespace Vault

open LeanSVM

/-- As many accounts as a version 1 transaction holds. -/
abbrev maxAccounts : UInt64 := 64

/-! The program's own scratch memory. Solana gives each call 32 KB here and zeroes it first. -/
namespace Heap
abbrev start : Ptr := 0x300000000
/-- `maxAccounts` pointers of 8 bytes. -/
abbrev accounts : Ptr := start
/-- A byte for each account: 1 if the exchange was given an escrow there. -/
abbrev escrows : Ptr := start + 0x200
/-- The call to the exchange: a 40-byte header, then 16 bytes and 56 bytes per account. -/
abbrev call : Ptr := start + 0x240
abbrev callMetas : Ptr := start + 0x400
abbrev callInfos : Ptr := start + 0x800
end Heap

/-- The `i`th account. Callers check `i` against the number of accounts first. -/
@[inline] def account (i : UInt64) : SolanaM AccountView :=
  loadU64 Heap.accounts (i * 8)

/-- Fill the table and return where the accounts end. -/
def indexAccounts (cursor : Ptr) (i count : UInt64) : SolanaM Ptr := do
  if h : i < count then
    let marker ← loadU8 cursor 0
    if marker == ABI.nonDupMarker then
      storeU64 Heap.accounts (i * 8) cursor
    else
      storeU64 Heap.accounts (i * 8) (← account marker.toUInt64)
    indexAccounts (← AccountView.nextCursor cursor) (i + 1) count
  else
    return cursor
termination_by count.toNat - i.toNat
decreasing_by
  have := UInt64.lt_iff_toNat_lt.mp h
  have := count.toNat_lt
  rw [UInt64.toNat_add, UInt64.toNat_one]
  omega

end Vault
