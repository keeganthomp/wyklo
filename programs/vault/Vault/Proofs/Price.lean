import Vault.Proofs.Checks

/-!
# A trade is never valued in the thief's favor

If the true prices are inside the range Pyth reported, the vault counts at least what it gave up and at most what it
got. Written without division, so nothing is lost to rounding.
-/

namespace Vault

open LeanSVM

theorem floor_reads {a b d : UInt64} :
    Reads (Math.mulDiv64 a b d) fun _ q => 0 < d.toNat ∧ q.toNat = a.toNat * b.toNat / d.toNat :=
  ⟨fun h => by obtain ⟨pos, q, rfl⟩ := (Math.mulDiv64_ok_iff ..).mp h; exact ⟨rfl, pos, q⟩⟩

/-- Neither what `m` does nor its answer depends on the state. -/
private def Stateless {α : Type} (m : SolanaM α) : Prop :=
  ∀ {s s' a}, m s = .ok a s' → s = s' ∧ ∀ t, m t = .ok a t

private theorem Stateless.bind {α β : Type} {m : SolanaM α} {f : α → SolanaM β} (hm : Stateless m)
    (hf : ∀ a, Stateless (f a)) : Stateless (m >>= f) := fun h => by
  step e h
  obtain ⟨rfl, first⟩ := hm e
  obtain ⟨rfl, second⟩ := hf _ h
  exact ⟨rfl, fun t => by simp only [Bind.bind, SolanaM.bind, first t, second t]⟩

private theorem Stateless.pure {α : Type} {a : α} : Stateless (pure a) := fun h => by cases h; exact ⟨rfl, fun _ => rfl⟩

private theorem Stateless.require {c : Bool} {e : UInt64} : Stateless (SolanaM.require c e) := fun h => by
  obtain ⟨rfl, rfl⟩ := require_ok h; exact ⟨rfl, fun _ => rfl⟩

private theorem Stateless.floor {a b d : UInt64} : Stateless (Math.mulDiv64 a b d) := fun h => by
  obtain ⟨pos, q, rfl⟩ := (Math.mulDiv64_ok_iff ..).mp h
  exact ⟨rfl, fun _ => (Math.mulDiv64_ok_iff ..).mpr ⟨pos, q, rfl⟩⟩

private theorem Stateless.ceil {a b d : UInt64} : Stateless (Math.mulDiv64Ceil a b d) := by
  unfold Math.mulDiv64Ceil checkedAdd64
  repeat' first
    | exact Stateless.pure
    | exact Stateless.require
    | exact Stateless.floor
    | refine Stateless.bind ?_ fun _ => ?_
    | split

theorem ceil_reads {a b d : UInt64} :
    Reads (Math.mulDiv64Ceil a b d) fun _ q =>
      0 < d.toNat ∧ q.toNat = (a.toNat * b.toNat + d.toNat - 1) / d.toNat := by
  refine ⟨fun {s s' q} h => ?_⟩
  obtain ⟨rfl, any⟩ := Stateless.ceil h
  -- lean-svm's theorem asks for room on the stack, so use it on a state that has some.
  obtain ⟨pos, q, -⟩ := Math.mulDiv64Ceil_ok_spec _ _ _ _ { s with stackSp := 8 } _ (by simp) (any _)
  exact ⟨rfl, pos, q⟩

/-- Rounding up loses nothing. -/
private theorem ceil_covers {n d q : Nat} (pos : 0 < d) (h : q = (n + d - 1) / d) : n ≤ q * d := by
  have whole := Nat.div_add_mod (n + d - 1) d
  have := Nat.mod_lt (n + d - 1) pos
  rw [← h, Nat.mul_comm] at whole
  omega

/-! ## From shares to tokens -/

/-- `perToken` drops a mantissa's last bits. What is left, times the last one's worth, is just under it. -/
private theorem cut {bits : UInt64} (low : 1013 ≤ (power bits).toNat) (high : (power bits).toNat ≤ 1033) :
    let billionths := mantissa bits >>> (1045 - power bits)
    let unit := 2 ^ (1045 - (power bits).toNat)
    unit * billionths.toNat ≤ (mantissa bits).toNat ∧ (mantissa bits).toNat ≤ unit * (billionths + 1).toNat ∧
    2 ^ (1075 - (power bits).toNat) = 2 ^ 30 * unit := by
  have shift : ((1045 : UInt64) - power bits).toNat = 1045 - (power bits).toNat :=
    UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (Nat.le_trans high (by decide)))
  have small : (mantissa bits).toNat < 2 ^ 53 := by
    rw [mantissa, UInt64.toNat_or, UInt64.toNat_and]
    exact Nat.or_lt_two_pow (Nat.lt_of_le_of_lt Nat.and_le_right (by decide)) (by decide)
  have powers : 2 ^ (1075 - (power bits).toNat) = 2 ^ 30 * 2 ^ (1045 - (power bits).toNat) := by
    rw [show 1075 - (power bits).toNat = 30 + (1045 - (power bits).toNat) by omega, Nat.pow_add]
  have shifted : (mantissa bits >>> (1045 - power bits)).toNat =
      (mantissa bits).toNat / 2 ^ (1045 - (power bits).toNat) := by
    rw [UInt64.toNat_shiftRight, shift, Nat.mod_eq_of_lt (by omega), Nat.shiftRight_eq_div_pow]
  have wide := Nat.two_pow_pos (1045 - (power bits).toNat)
  dsimp only
  rw [powers, UInt64.toNat_add, shifted, UInt64.toNat_one]
  generalize 2 ^ (1045 - (power bits).toNat) = unit at *
  have whole := Nat.div_add_mod (mantissa bits).toNat unit
  have rest := Nat.mod_lt (mantissa bits).toNat wide
  have less := Nat.div_le_self (mantissa bits).toNat unit
  rw [Nat.mod_eq_of_lt (by omega), Nat.mul_add]
  exact ⟨by omega, by omega, rfl⟩

/-- `result` is what a token is worth if a share is worth `price`. The mint says how many shares a token stands for,
which is `mantissa bits * 2 ^ (power bits - 1075)`, and it is not about to change. -/
structure Shares (s : SvmState) (mint : AccountView) (offset now price : UInt64) (up : Bool) (result bits : UInt64) :
    Prop where
  inside : offset.toNat + Multiplier.size.toNat ≤ (s.readU64 (mint + 80)).toNat
  isMultiplier : s.readU32 (field mint offset + 0) = Multiplier.tag
  settled :
    let changesAt := s.readU64 (field mint offset + Multiplier.changesAt)
    now + multiplierPause < changesAt ∨ changesAt + multiplierPause < now
  inForce : bits = s.readU64 (field mint offset +
    if now < s.readU64 (field mint offset + Multiplier.changesAt) then Multiplier.current else Multiplier.next)
  covers :
    if up then price.toNat * (mantissa bits).toNat ≤ result.toNat * 2 ^ (1075 - (power bits).toNat)
    else result.toNat * 2 ^ (1075 - (power bits).toNat) ≤ price.toNat * (mantissa bits).toNat

/-- `result` is the price of a token: `price` itself if the listing says that it is, and `Shares` if not. -/
def PerToken (s : SvmState) (mint listing : AccountView) (now price : UInt64) (up : Bool) (result : UInt64) : Prop :=
  let offset := s.readU64 (listing + (88 + ListingField.multiplier))
  if offset = 0 then result = price else ∃ bits, Shares s mint offset now price up result bits

/-- **A stock's price is right for its token.** Rounded against the trade, whatever the multiplier. -/
theorem perToken_reads {mint listing : AccountView} {now price : UInt64} {up : Bool} :
    Reads (perToken mint listing now price up) (PerToken · mint listing now price up ·) := by
  refine ⟨fun {s s' result} h => ?_⟩
  unfold PerToken
  unfold perToken AccountView.readDataU64 AccountView.dataLen loadU32 loadU64 at h
  simp only [ABI.accDataOffset, ABI.accDataLenOffset] at h
  step e h; cases e
  generalize s.readU64 (listing + (88 + ListingField.multiplier)) = offset at *
  split at h
  · rename_i none; cases h; exact ⟨rfl, by simp [eq_of_beq none]⟩
  rename_i some; rw [beq_iff_eq] at some
  step e h; cases e
  step e h; obtain ⟨inside, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨isMultiplier, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨settled, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨inRange, rfl⟩ := require_ok e
  simp only [Bool.and_eq_true, Bool.or_eq_true, decide_eq_true_eq, beq_iff_eq, UInt64.le_iff_toNat_le]
    at inside isMultiplier settled inRange
  have inside : offset.toNat + Multiplier.size.toNat ≤ (s.readU64 (mint + 80)).toNat := by
    have := inside.2
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr inside.1)] at this
    have := inside.1
    omega
  obtain ⟨under, over, powers⟩ := cut inRange.1 inRange.2
  rw [ite_eq_right some]
  cases up
  · obtain ⟨rfl, -, q⟩ := floor_reads.ok h
    refine ⟨rfl, _, inside, isMultiplier, settled, rfl, ?_⟩
    rw [ite_eq_right Bool.false_ne_true, powers, ← Nat.mul_assoc]
    calc result.toNat * 2 ^ 30 * _ ≤ _ := Nat.mul_le_mul_right _ (by rw [q]; exact Nat.div_mul_le_self _ (2 ^ 30))
      _ ≤ _ := by rw [Nat.mul_assoc, Nat.mul_comm (UInt64.toNat _) (2 ^ _)]; exact Nat.mul_le_mul_left _ under
  · obtain ⟨rfl, pos, q⟩ := ceil_reads.ok h
    refine ⟨rfl, _, inside, isMultiplier, settled, rfl, ?_⟩
    rw [ite_eq_left rfl, powers, ← Nat.mul_assoc]
    calc _ ≤ _ := Nat.mul_le_mul_left _ over
      _ = _ := by rw [Nat.mul_comm (2 ^ _), ← Nat.mul_assoc]
      _ ≤ result.toNat * 2 ^ 30 * _ := Nat.mul_le_mul_right _ (ceil_covers pos q)

/-! ## Valuing a trade -/

/-- The power of ten is the token's decimals and its price's, less the 14 that USDC has. -/
def Tens (s : SvmState) (mint update : AccountView) (tens : UInt64) : Prop :=
  tens.toNat ≤ 3 ∧ tens.toNat + 14 = (s.readU8 (mint + (88 + TokenField.mintDecimals))).toNat +
    (0 - s.readU32 (update + (88 + PriceField.exponent))).toNat

theorem scaleOf_reads {mint update : AccountView} : Reads (scaleOf mint update) (Tens · mint update ·) := by
  refine ⟨fun {s s' tens} h => ?_⟩
  unfold scaleOf AccountView.dataLen AccountView.readDataU8 AccountView.readDataU32 at h
  simp only [ABI.accDataOffset] at h
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; cases e
  step e h; obtain ⟨inRange, rfl⟩ := require_ok e
  cases h
  simp only [Bool.and_eq_true, decide_eq_true_eq, UInt64.le_iff_toNat_le] at inRange
  unfold Tens
  rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr inRange.1)]
  have a := UInt8.toNat_lt (s.readU8 (mint + (88 + TokenField.mintDecimals)))
  have b := UInt32.toNat_lt (0 - s.readU32 (update + (88 + PriceField.exponent)))
  have sum : ∀ (x : UInt8) (y : UInt32), (x.toUInt64 + y.toUInt64).toNat = x.toNat + y.toNat := fun x y => by
    rw [UInt64.toNat_add, UInt8.toNat_toUInt64, UInt32.toNat_toUInt64, Nat.mod_eq_of_lt]
    have := x.toNat_lt; have := y.toNat_lt; omega
  rw [sum] at inRange ⊢
  refine ⟨rfl, ?_⟩
  change 14 ≤ _ ∧ _ ≤ 17 at inRange
  change _ - 14 ≤ 3 ∧ _ - 14 + 14 = _
  omega

/-- The scale that the values below are in is the power of ten that `scaleOf_reads` finds. -/
theorem scale_eq {tens : UInt64} (h : tens.toNat ≤ 3) : (scale tens).toNat = 10 ^ tens.toNat := by
  have : tens = 0 ∨ tens = 1 ∨ tens = 2 ∨ tens = 3 := by simp only [← UInt64.toNat_inj, UInt64.reduceToNat]; omega
  rcases this with rfl | rfl | rfl | rfl <;> rfl

private theorem scaled {usdc tens : UInt64} (range : usdc.toNat ≤ 2 ^ 50) :
    (usdc * scale tens).toNat = usdc.toNat * (scale tens).toNat := by
  have small : (scale tens).toNat ≤ 1000 := by
    unfold scale; (repeat' split) <;> decide
  rw [UInt64.toNat_mul, Nat.mod_eq_of_lt (Nat.lt_of_le_of_lt (Nat.mul_le_mul range small) (by decide))]

/-- `units` at any token price up to `priceHigh` and any USDC price from `usdcLow` are worth no more than the value
counted. -/
theorem valueHigh_covers {tens units priceHigh usdcLow value : UInt64} {s s' : SvmState} {price usdc : Nat}
    (range : usdcLow.toNat ≤ 2 ^ 50) (h : valueHigh tens units priceHigh usdcLow s = .ok value s')
    (hs : price ≤ priceHigh.toNat) (hu : usdcLow.toNat ≤ usdc) :
    units.toNat * price ≤ value.toNat * (usdc * (scale tens).toNat) := by
  obtain ⟨-, pos, q⟩ := ceil_reads.ok h
  have up := ceil_covers pos q
  rw [scaled range] at up
  calc units.toNat * price ≤ units.toNat * priceHigh.toNat := Nat.mul_le_mul_left _ hs
    _ ≤ value.toNat * (usdcLow.toNat * (scale tens).toNat) := up
    _ ≤ value.toNat * (usdc * (scale tens).toNat) := Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)

/-- `units` at any token price from `priceLow` and any USDC price up to `usdcHigh` are worth at least the value
counted. -/
theorem valueLow_covers {tens units priceLow usdcHigh value : UInt64} {s s' : SvmState} {price usdc : Nat}
    (range : usdcHigh.toNat ≤ 2 ^ 50) (h : valueLow tens units priceLow usdcHigh s = .ok value s')
    (hs : priceLow.toNat ≤ price) (hu : usdc ≤ usdcHigh.toNat) :
    value.toNat * (usdc * (scale tens).toNat) ≤ units.toNat * price := by
  obtain ⟨-, -, q⟩ := floor_reads.ok h
  rw [scaled range] at q
  calc value.toNat * (usdc * (scale tens).toNat) ≤ value.toNat * (usdcHigh.toNat * (scale tens).toNat) :=
        Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ hu)
    _ ≤ units.toNat * priceLow.toNat := by rw [q]; exact Nat.div_mul_le_self _ _
    _ ≤ units.toNat * price := Nat.mul_le_mul_left _ hs

end Vault
