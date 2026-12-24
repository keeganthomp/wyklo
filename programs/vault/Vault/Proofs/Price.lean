import Vault.Price

/-!
# A trade is never valued in the thief's favor

If the true prices are inside the range Pyth reported, the vault counts at least what it gave up and at most
what it got.
-/

namespace Vault

open LeanSVM Kit

/-- Selling: `units` at any token price up to `priceHigh` and any USDC price from `usdcLow` are worth no more than
the value counted. Written without division, so nothing is lost to rounding. -/
theorem valueHigh_covers {units priceHigh usdcLow gap value : UInt64} {s s' : SvmState} {price usdc : Nat}
    (stack : 8 ≤ s.stackSp.toNat) (range : usdcLow.toNat ≤ 2 ^ 50) (gaps : gap.toNat ≤ 1000)
    (h : valueHigh units priceHigh usdcLow gap s = .ok value s')
    (hs : price ≤ priceHigh.toNat) (hu : usdcLow.toNat ≤ usdc) :
    units.toNat * price ≤ value.toNat * (usdc * gap.toNat) := by
  obtain ⟨pos, q, -⟩ := mulDiv64Ceil_ok 8 stack (Nat.le_refl _) h
  rw [mul_toNat (Nat.lt_of_le_of_lt (Nat.mul_le_mul range gaps) (by decide))] at pos q
  have up : units.toNat * priceHigh.toNat ≤ value.toNat * (usdcLow.toNat * gap.toNat) := by
    have whole := Nat.div_add_mod (units.toNat * priceHigh.toNat + usdcLow.toNat * gap.toNat - 1) (usdcLow.toNat * gap.toNat)
    have := Nat.mod_lt (units.toNat * priceHigh.toNat + usdcLow.toNat * gap.toNat - 1) pos
    rw [← q, Nat.mul_comm (usdcLow.toNat * gap.toNat) value.toNat] at whole
    omega
  calc units.toNat * price ≤ units.toNat * priceHigh.toNat := Nat.mul_le_mul_left _ hs
    _ ≤ value.toNat * (usdcLow.toNat * gap.toNat) := up
    _ ≤ value.toNat * (usdc * gap.toNat) := Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)

/-- Buying: `units` at any token price from `priceLow` and any USDC price up to `usdcHigh` are worth at least the
value counted. -/
theorem valueLow_covers {units priceLow usdcHigh gap value : UInt64} {s s' : SvmState} {price usdc : Nat}
    (stack : 8 ≤ s.stackSp.toNat) (range : usdcHigh.toNat ≤ 2 ^ 50) (gaps : gap.toNat ≤ 1000)
    (h : valueLow units priceLow usdcHigh gap s = .ok value s')
    (hs : priceLow.toNat ≤ price) (hu : usdc ≤ usdcHigh.toNat) :
    value.toNat * (usdc * gap.toNat) ≤ units.toNat * price := by
  obtain ⟨-, q, -⟩ := mulDiv64_ok 8 stack (Nat.le_refl _) h
  rw [mul_toNat (Nat.lt_of_le_of_lt (Nat.mul_le_mul range gaps) (by decide))] at q
  calc value.toNat * (usdc * gap.toNat) ≤ value.toNat * (usdcHigh.toNat * gap.toNat) :=
        Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)
    _ ≤ units.toNat * priceLow.toNat := by rw [q]; exact Nat.div_mul_le_self _ _
    _ ≤ units.toNat * price := Nat.mul_le_mul_left _ hs

end Vault
