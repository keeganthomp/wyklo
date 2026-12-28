import Vault.Proofs.MemoryTrading

/-! # Finding the accounts -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {s : SvmState} {i n : Nat}

/-- The first `i` accounts have been found. Nothing has changed but the table of where they are. -/
structure Indexed (input : Input) (i : Nat) (s : SvmState) : Prop where
  wrote : Wrote (Memory.table inputStart) 256 input.start s
  table : ∀ j < i, accountAt inputStart s (.ofNat j) = input.account j
  small : i ≤ 64

theorem table_at {i : Nat} (h : i < 64) : (Memory.table inputStart + .ofNat i * 4 + 0).toNat = heapStart + 0x10 + i * 4 := by
  unfold Memory.table Memory.scratch
  rw [show inputStart - 0xfffffff0 = 0x300000010 from rfl]
  simp only [UInt64.toNat_add, UInt64.toNat_mul, UInt64.toNat_ofNat', UInt64.reduceToNat]
  omega

/-- The program works out where the next entry is as `Input.Laid` says. -/
theorem round_up (x : UInt64) : (x &&& ABI.align8Mask).toNat = x.toNat / 8 * 8 := by
  rw [UInt64.toNat_and]
  apply Nat.eq_of_testBit_eq
  intro i
  rw [Nat.testBit_and, show (8 : Nat) = 2 ^ 3 from rfl, Nat.testBit_mul_two_pow, Nat.testBit_div_two_pow]
  by_cases low : 3 ≤ i
  · by_cases high : i < 64
    · have : ∀ i, i < 64 → 3 ≤ i → ABI.align8Mask.toNat.testBit i = true := by decide
      simp [this i high low, low, Nat.sub_add_cancel low]
    · have := Nat.testBit_lt_two_pow (Nat.lt_of_lt_of_le x.toNat_lt
        (Nat.pow_le_pow_right (by decide) (Nat.not_lt.mp high)))
      simp [low, Nat.sub_add_cancel low, this]
  · have : ∀ i, i < 3 → ABI.align8Mask.toNat.testBit i = false := by decide
    simp [this i (by omega), low]

theorem table_nat : (Memory.table inputStart).toNat = heapStart + 0x10 := rfl

theorem Indexed.handed (x : Indexed input i s) : Same Handed input.start s :=
  x.wrote.handed (by rw [table_nat]; decide)

/-- An address survives being stored as 4 bytes. -/
theorem stored {acc : AccountView} (low : 0x400000000 ≤ acc.toNat) (high : acc.toNat < 0x500000000) :
    inputStart + (acc - inputStart).toUInt32.toUInt64 = acc := by
  have less : (acc - inputStart).toNat = acc.toNat - 0x400000000 :=
      UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr low)
  apply UInt64.toNat_inj.mp
  rw [UInt64.toNat_add, UInt32.toNat_toUInt64, UInt64.toNat_toUInt32, less,
      show inputStart.toNat = 0x400000000 from rfl]
  omega

theorem slot_top (laid : input.Laid) (h : i < input.count) : (input.slot i).toNat + 8 ≤ 0x500000000 := by
  have := laid.step h; have := laid.mono (i := i + 1) h (Nat.le_refl _); have fits := laid.fits
  unfold Input.finish at fits
  omega

theorem slot_handed (laid : input.Laid) (h : i < input.count) : Covers Handed (input.slot i) 8 := by
  have low := laid.low (Nat.le_of_lt h)
  have := slot_top laid h
  exact ⟨by omega, fun x _ _ => by unfold Handed; omega⟩

/-- Entry `i` is written down, and the search goes on from the next entry. -/
theorem Indexed.next {place : UInt32} (x : Indexed input i s) (h : i < 64)
    (found : inputStart + place.toUInt64 = input.account i) :
    Safe input (rawStoreU32 (Memory.table inputStart + .ofNat i * 4 + 0) place) s fun _ s' =>
      Indexed input (i + 1) s' := by
  have place_ := table_at h
  refine ⟨.store32 ⟨by omega, _, _, .heap, by omega, by omega⟩, fun e => ?_⟩
  cases e
  have w := Wrote.store32 (s := s) (p := Memory.table inputStart + .ofNat i * 4 + 0) (v := place) (by omega)
  refine ⟨x.wrote.trans (w.widen (by rw [table_nat]; omega) (by rw [table_nat]; omega)), fun j hj => ?_, h⟩
  rcases Nat.lt_or_ge j i with l | l
  · have other := table_at (i := j) (by omega)
    rw [← x.table j l, accountAt, accountAt, w.readU32 (by omega) (by omega)]
  · obtain rfl : j = i := by omega
    rw [accountAt, readU32_writeU32_same]
    exact found

/-- **Finding the accounts** fills the table and changes nothing else. -/
theorem index_safe {i count : UInt64} (laid : input.Laid) (all : count.toNat = input.count)
    (few : count.toNat ≤ 64) (x : Indexed input i.toNat s) (low : i.toNat ≤ count.toNat) :
    Safe input (Memory.index inputStart (input.slot i.toNat) i count) s fun p s' =>
      p = input.slot input.count ∧ Indexed input input.count s' := by
  generalize at_ : input.slot i.toNat = cursor
  induction cursor, i using Memory.index.induct (count := count) generalizing s with
  | case1 cursor i more full again =>
    subst at_
    rw [Memory.index, dite_eq_left more]
    have more := UInt64.lt_iff_toNat_lt.mp more
    have h : i.toNat < input.count := by omega
    have few : i.toNat < 64 := by omega
    have entry := slot_handed laid h
    have wrap := slot_top laid h
    have step : (i + 1).toNat = i.toNat + 1 := add_nat (by simp only [UInt64.reduceToNat]; omega)
    have masked : (i &&& 63) = .ofNat i.toNat := by
      apply UInt64.toNat_inj.mp
      rw [UInt64.toNat_and, UInt64.toNat_ofNat', Nat.mod_eq_of_lt i.toNat_lt]
      exact Nat.and_two_pow_sub_one_of_lt_two_pow (n := 6) few
    rw [masked]
    unfold loadU8 storeU32 loadU64 loadU32
    rw [UInt64.add_zero]
    refine .load8 ⟨by omega, _, _, .entry h, by omega, by omega⟩ ?_
    rw [show s.readU8 (input.slot i.toNat) = input.marker i.toNat from
      x.handed.readU8 ⟨by omega, fun x _ _ => entry.2 x (by omega) (by omega)⟩]
    dsimp only
    split
    case isTrue first =>
      have first := beq_iff_eq.mp first
      have has : input.Has (input.slot i.toNat) := ⟨_, h, first, rfl⟩
      have here : input.account i.toNat = input.slot i.toNat := ite_eq_left first
      have b := laid.bounds has
      refine Safe.bind (x.next few (by rw [here]; exact stored (by omega) (by omega))) fun _ s₁ x₁ => ?_
      have at_ : (input.slot i.toNat + ABI.accDataLenOffset).toNat = (input.slot i.toNat).toNat + 80 :=
        add_nat (by simp only [ABI.accDataLenOffset, UInt64.reduceToNat]; omega)
      refine .load64 ⟨by omega, _, _, .header has, by omega, by omega⟩ ?_
      refine full _ (by rw [step]; exact x₁) (by omega) ?_
      rw [step, x₁.handed.readU64 ⟨by omega, fun x _ _ => by unfold Handed; omega⟩]
      have next := laid.account _ h first
      unfold Input.room size at b
      unfold size at next
      apply UInt64.toNat_inj.mp
      simp only [ABI.accDataLenOffset, ABI.accStrideRoundAdd] at *
      rw [next, UInt64.toNat_add, round_up, UInt64.toNat_add]
      simp only [UInt64.reduceToNat]
      omega
    case isFalse other =>
      have other := fun e => other (beq_iff_eq.mpr e)
      obtain ⟨next, earlier, first⟩ := laid.again _ h other
      have number : (input.marker i.toNat).toUInt64 = .ofNat (input.marker i.toNat).toNat := UInt64.toNat_inj.mp (by
        rw [UInt8.toNat_toUInt64, UInt64.toNat_ofNat', Nat.mod_eq_of_lt]
        have := (input.marker i.toNat).toNat_lt; omega)
      rw [number]
      have at_ := table_at (i := (input.marker i.toNat).toNat) (by omega)
      refine .load32 ⟨by omega, _, _, .heap, by omega, by omega⟩ ?_
      have found : inputStart + (s.readU32 _).toUInt64 = _ := x.table _ earlier
      refine Safe.bind (x.next few (found.trans ?_)) fun _ s₁ x₁ => ?_
      · unfold Input.account; rw [ite_eq_right other]; exact ite_eq_left first
      refine again (by rw [step]; exact x₁) (by omega) ?_
      have after : (input.slot i.toNat + 8).toNat = (input.slot i.toNat).toNat + 8 :=
        add_nat (by change _ + 8 < _; omega)
      rw [step]
      exact UInt64.toNat_inj.mp (next.trans after.symm)
  | case2 cursor i done =>
    subst at_
    rw [Memory.index, dite_eq_right done]
    have done := Nat.not_lt.mp fun h => done (UInt64.lt_iff_toNat_lt.mpr h)
    have : i.toNat = input.count := by omega
    rw [this] at x ⊢
    exact .any ⟨rfl, x⟩

end Vault
