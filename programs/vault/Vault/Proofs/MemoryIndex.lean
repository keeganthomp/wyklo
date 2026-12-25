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

/-- Entry `i` is an account, or refers to one before it that has been found already. -/
theorem entry_safe (laid : input.Laid) (x : Indexed input i s) (h : i < input.count) :
    Safe input (if input.marker i == ABI.nonDupMarker then pure (input.slot i)
      else Memory.account inputStart (input.marker i).toUInt64) s fun a s' => s = s' ∧ a = input.account i := by
  unfold Input.account
  split
  case isTrue first => rw [ite_eq_left (beq_iff_eq.mp first)]; exact .any ⟨rfl, rfl⟩
  case isFalse other =>
    have other := fun e => other (beq_iff_eq.mpr e)
    obtain ⟨-, earlier, first⟩ := laid.again i h other
    rw [ite_eq_right other]
    have small := x.small
    have number : (input.marker i).toUInt64 = .ofNat (input.marker i).toNat := UInt64.toNat_inj.mp (by
      rw [UInt8.toNat_toUInt64, UInt64.toNat_ofNat', Nat.mod_eq_of_lt]; have := (input.marker i).toNat_lt; omega)
    rw [number]
    have at_ := table_at (i := (input.marker i).toNat) (by omega)
    refine (Safe.reads account_reads (.bind (.load32 ⟨by omega, _, _, .heap, by omega, by omega⟩) fun _ => .pure)).imp
      fun a _ ⟨e, found⟩ => ⟨e, ?_⟩
    rw [found, x.table _ earlier, Input.account]; exact ite_eq_left first

/-- The next entry is where Solana put it. -/
theorem next_safe (laid : input.Laid) (x : Indexed input n s) (h : i < input.count) :
    Safe input (AccountView.nextCursor (input.slot i)) s fun p s' => s = s' ∧ p = input.slot (i + 1) := by
  have entry := slot_handed laid h
  have wrap := slot_top laid h
  have mark : s.readU8 (input.slot i) = input.marker i :=
    x.handed.readU8 ⟨by omega, fun x _ _ => entry.2 x (by omega) (by omega)⟩
  unfold AccountView.nextCursor
  refine .load8 ⟨by omega, _, _, .entry h, by omega, by omega⟩ ?_
  rw [mark]
  split
  case isTrue first =>
    have first := beq_iff_eq.mp first
    have has : input.Has (input.slot i) := ⟨i, h, first, rfl⟩
    have b := laid.bounds has
    have at_ : (input.slot i + 80).toNat = (input.slot i).toNat + 80 :=
        add_nat (by simp only [UInt64.reduceToNat]; omega)
    refine .load64 ⟨by simp only [ABI.accDataLenOffset]; omega, _, _, .header has,
        by simp only [ABI.accDataLenOffset]; omega,
      by simp only [ABI.accDataLenOffset]; omega⟩ <| .any ⟨rfl, ?_⟩
    rw [x.handed.readU64 ⟨by simp only [ABI.accDataLenOffset]; omega, fun x _ _ => by
      simp only [ABI.accDataLenOffset] at *; unfold Handed; omega⟩]
    have next := laid.account i h first
    unfold Input.room size at b
    unfold size at next
    apply UInt64.toNat_inj.mp
    simp only [ABI.accDataLenOffset, ABI.accStrideRoundAdd] at *
    rw [next, UInt64.toNat_add, round_up, UInt64.toNat_add]
    simp only [UInt64.reduceToNat]
    omega
  case isFalse other =>
    refine .any ⟨rfl, UInt64.toNat_inj.mp ?_⟩
    rw [(laid.again i h fun e => other (beq_iff_eq.mpr e)).1]
    exact add_nat (by simp only [UInt64.reduceToNat]; omega)

/-- Lean writes out what follows a choice in both of its branches. -/
theorem Safe.choice {α β : Type} {c : Prop} [Decidable c] {a b : SolanaM α} {f : α → SolanaM β} {Q : β → SvmState →
    Prop}
    (h : Safe input ((if c then a else b) >>= f) s Q) : Safe input (if c then a >>= f else b >>= f) s Q := by
  split at h <;> rename_i yes
  · rwa [ite_eq_left yes]
  · rwa [ite_eq_right yes]

/-- **Finding the accounts** fills the table and changes nothing else. -/
theorem index_safe {i count : UInt64} (laid : input.Laid) (all : count.toNat = input.count)
    (x : Indexed input i.toNat s)
    (low : i.toNat ≤ count.toNat) :
    Safe input (Memory.index inputStart (input.slot i.toNat) i count) s fun p s' =>
      p = input.slot input.count ∧ Indexed input input.count s' := by
  generalize at_ : input.slot i.toNat = cursor
  induction cursor, i using Memory.index.induct (count := count) generalizing s with
  | case1 cursor i more ih =>
    subst at_
    rw [Memory.index, dite_eq_left more]
    have more := UInt64.lt_iff_toNat_lt.mp more
    have h : i.toNat < input.count := by omega
    have entry := slot_handed laid h
    have wrap := slot_top laid h
    have step : (i + 1).toNat = i.toNat + 1 := add_nat (by
      have := count.toNat_lt; simp only [UInt64.reduceToNat]; omega)
    refine .check fun few => ?_
    have few : i.toNat < 64 := UInt64.lt_iff_toNat_lt.mp (of_decide_eq_true few)
    unfold loadU8 storeU32
    rw [UInt64.add_zero]
    refine .load8 ⟨by omega, _, _, .entry h, by omega, by omega⟩ ?_
    rw [show s.readU8 (input.slot i.toNat) = input.marker i.toNat from
      x.handed.readU8 ⟨by omega, fun x _ _ => entry.2 x (by omega) (by omega)⟩]
    refine Safe.choice ((entry_safe laid x h).bind fun acc _ ⟨e, found⟩ => ?_)
    subst e found
    have masked : (i &&& 63) = .ofNat i.toNat := by
      apply UInt64.toNat_inj.mp
      rw [UInt64.toNat_and, UInt64.toNat_ofNat', Nat.mod_eq_of_lt i.toNat_lt]
      exact Nat.and_two_pow_sub_one_of_lt_two_pow (n := 6) few
    rw [masked]
    have place_ := table_at few
    have b := laid.bounds (laid.has h)
    refine Safe.bind (Q := fun _ s' => Indexed input (i.toNat + 1) s')
      ⟨.store32 ⟨by omega, _, _, .heap, by omega, by omega⟩, fun e => ?_⟩ fun _ s₁ x₁ => ?_
    · cases e
      have w := Wrote.store32 (s := s) (p := Memory.table inputStart + .ofNat i.toNat * 4 + 0)
        (v := (input.account i.toNat - inputStart).toUInt32) (by omega)
      refine ⟨x.wrote.trans (w.widen (by rw [table_nat]; omega) (by rw [table_nat]; omega)), fun j hj => ?_, few⟩
      rcases Nat.lt_or_ge j i.toNat with l | l
      · have other := table_at (i := j) (by omega)
        rw [← x.table j l, accountAt, accountAt, w.readU32 (by omega) (by omega)]
      · obtain rfl : j = i.toNat := by omega
        rw [accountAt, readU32_writeU32_same]
        exact stored (by omega) (by omega)
    · refine (next_safe laid x₁ h).bind fun p _ ⟨e, next⟩ => ?_
      subst e next
      exact ih _ (by rw [step]; exact x₁) (by omega) (by rw [step])
  | case2 cursor i done =>
    subst at_
    rw [Memory.index, dite_eq_right done]
    have done := Nat.not_lt.mp fun h => done (UInt64.lt_iff_toNat_lt.mpr h)
    have : i.toNat = input.count := by omega
    rw [this] at x ⊢
    exact .any ⟨rfl, x⟩

end Vault
