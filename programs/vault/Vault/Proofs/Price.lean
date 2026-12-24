import Vault.Price

/-!
# A trade is never valued in the thief's favor

If the true prices are inside the range Pyth reported, the vault counts at least what it gave up and at most
what it got.
-/

namespace Vault

open LeanSVM Kit

/-- Selling: `lamports` at any SOL price up to `solHigh` and any USDC price from `usdcLow` are worth no more than
the value counted. Written without division, so nothing is lost to rounding. -/
theorem solValueHigh_covers {lamports solHigh usdcLow value : UInt64} {s s' : SvmState} {sol usdc : Nat}
    (stack : 8 ≤ s.stackSp.toNat) (range : usdcLow.toNat ≤ 2 ^ 50)
    (h : solValueHigh lamports solHigh usdcLow s = .ok value s')
    (hs : sol ≤ solHigh.toNat) (hu : usdcLow.toNat ≤ usdc) :
    lamports.toNat * sol ≤ value.toNat * (usdc * 1000) := by
  obtain ⟨pos, q, -⟩ := mulDiv64Ceil_ok 8 stack (Nat.le_refl _) h
  rw [mul_toNat (by simp only [decimalsGap, UInt64.reduceToNat]; omega)] at pos q
  simp only [decimalsGap, UInt64.reduceToNat] at pos q
  have up : lamports.toNat * solHigh.toNat ≤ value.toNat * (usdcLow.toNat * 1000) := by
    have whole := Nat.div_add_mod (lamports.toNat * solHigh.toNat + usdcLow.toNat * 1000 - 1) (usdcLow.toNat * 1000)
    have := Nat.mod_lt (lamports.toNat * solHigh.toNat + usdcLow.toNat * 1000 - 1) pos
    rw [← q, Nat.mul_comm (usdcLow.toNat * 1000) value.toNat] at whole
    omega
  calc lamports.toNat * sol ≤ lamports.toNat * solHigh.toNat := Nat.mul_le_mul_left _ hs
    _ ≤ value.toNat * (usdcLow.toNat * 1000) := up
    _ ≤ value.toNat * (usdc * 1000) := Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)

/-- Buying: `lamports` at any SOL price from `solLow` and any USDC price up to `usdcHigh` are worth at least the
value counted. -/
theorem solValueLow_covers {lamports solLow usdcHigh value : UInt64} {s s' : SvmState} {sol usdc : Nat}
    (stack : 8 ≤ s.stackSp.toNat) (range : usdcHigh.toNat ≤ 2 ^ 50)
    (h : solValueLow lamports solLow usdcHigh s = .ok value s')
    (hs : solLow.toNat ≤ sol) (hu : usdc ≤ usdcHigh.toNat) :
    value.toNat * (usdc * 1000) ≤ lamports.toNat * sol := by
  obtain ⟨-, q, -⟩ := mulDiv64_ok 8 stack (Nat.le_refl _) h
  rw [mul_toNat (by simp only [decimalsGap, UInt64.reduceToNat]; omega)] at q
  simp only [decimalsGap, UInt64.reduceToNat] at q
  calc value.toNat * (usdc * 1000) ≤ value.toNat * (usdcHigh.toNat * 1000) :=
        Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)
    _ ≤ lamports.toNat * solLow.toNat := by rw [q]; exact Nat.div_mul_le_self _ _
    _ ≤ lamports.toNat * sol := Nat.mul_le_mul_left _ hs

end Vault
