import Vault.Price

/-!
# A trade is never valued in the thief's favor

If the true prices are inside the range Pyth reported, the vault counts at least what it gave up and at most what it
got. Written without division, so nothing is lost to rounding.
-/

namespace Vault

open LeanSVM

private theorem scaled {usdc asset : UInt64} (range : usdc.toNat ≤ 2 ^ 50) :
    (usdc * scale asset).toNat = usdc.toNat * (scale asset).toNat := by
  have small : (scale asset).toNat ≤ 1000 := by
    unfold scale; (repeat' split) <;> decide
  rw [UInt64.toNat_mul, Nat.mod_eq_of_lt (Nat.lt_of_le_of_lt (Nat.mul_le_mul range small) (by decide))]

/-- `units` at any token price up to `priceHigh` and any USDC price from `usdcLow` are worth no more than the value
counted. -/
theorem valueHigh_covers {asset units priceHigh usdcLow value : UInt64} {s s' : SvmState} {price usdc : Nat}
    (stack : 8 ≤ s.stackSp.toNat) (range : usdcLow.toNat ≤ 2 ^ 50)
    (h : valueHigh asset units priceHigh usdcLow s = .ok value s')
    (hs : price ≤ priceHigh.toNat) (hu : usdcLow.toNat ≤ usdc) :
    units.toNat * price ≤ value.toNat * (usdc * (scale asset).toNat) := by
  obtain ⟨pos, q, -⟩ := Math.mulDiv64Ceil_ok_spec _ _ _ _ _ _ stack h
  rw [scaled range] at pos q
  have up : units.toNat * priceHigh.toNat ≤ value.toNat * (usdcLow.toNat * (scale asset).toNat) := by
    generalize usdcLow.toNat * (scale asset).toNat = d at *
    have whole := Nat.div_add_mod (units.toNat * priceHigh.toNat + d - 1) d
    have := Nat.mod_lt (units.toNat * priceHigh.toNat + d - 1) pos
    rw [← q, Nat.mul_comm d value.toNat] at whole
    omega
  calc units.toNat * price ≤ units.toNat * priceHigh.toNat := Nat.mul_le_mul_left _ hs
    _ ≤ value.toNat * (usdcLow.toNat * (scale asset).toNat) := up
    _ ≤ value.toNat * (usdc * (scale asset).toNat) := Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)

/-- `units` at any token price from `priceLow` and any USDC price up to `usdcHigh` are worth at least the value
counted. -/
theorem valueLow_covers {asset units priceLow usdcHigh value : UInt64} {s s' : SvmState} {price usdc : Nat}
    (stack : 8 ≤ s.stackSp.toNat) (range : usdcHigh.toNat ≤ 2 ^ 50)
    (h : valueLow asset units priceLow usdcHigh s = .ok value s')
    (hs : priceLow.toNat ≤ price) (hu : usdc ≤ usdcHigh.toNat) :
    value.toNat * (usdc * (scale asset).toNat) ≤ units.toNat * price := by
  obtain ⟨-, q, -⟩ := Math.mulDiv64_ok_spec _ _ _ _ _ _ stack h
  rw [scaled range] at q
  calc value.toNat * (usdc * (scale asset).toNat) ≤ value.toNat * (usdcHigh.toNat * (scale asset).toNat) :=
        Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)
    _ ≤ units.toNat * priceLow.toNat := by rw [q]; exact Nat.div_mul_le_self _ _
    _ ≤ units.toNat * price := Nat.mul_le_mul_left _ hs

end Vault
