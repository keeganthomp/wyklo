import Vault
import Vault.Proofs.MemoryIndex
import Vault.Proofs.MemoryListing

/-!
# The whole program

`entrypoint_safe` is the result: from the moment Solana starts the program, every read and write is inside the memory it
was given, and each instruction does this and nothing else.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {s s' : SvmState}

/-- The instruction that ran, and what it did, from `s` to `s'`. -/
inductive Did (input : Input) (infos data : Ptr) (len : UInt64) (s s' : SvmState) : Prop
  | approve : s.readU8 data = Tag.approve → input.count = 4 →
      approve inputStart infos data (data + len) s = .ok () s' →
      Settles input (input.account 1) vaultSize (key s (data + len)) s s' → Did input infos data len s s'
  | revoke : s.readU8 data = Tag.revoke → input.count = 2 → revoke inputStart (data + len) s = .ok () s' →
      Same (Except (input.account 1) Field.tradingKey 32) s s' → Did input infos data len s s'
  | withdraw : s.readU8 data = Tag.withdraw → Withdrew input (s.readU64 (data + 1)) s s' →
      Did input infos data len s s'
  | close : s.readU8 data = Tag.close → input.count = 3 → close inputStart (data + len) s = .ok () s' →
      Same (fun x => Beyond input [input.account 1] x ∧ Outside (input.account 0 + 72) 8 x) s s' →
      Did input infos data len s s'
  | swap {priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut} : s.readU8 data = Tag.swap →
      8 < input.count →
      Traded input data len s s' priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut →
      Did input infos data len s s'
  | list : s.readU8 data = Tag.list → input.count = 6 → list inputStart infos data (data + len) s = .ok () s' →
      Settles input (input.account 3) listingSize (key s (data + len)) s s' → Did input infos data len s s'

/-- Where the instruction's data is, and how long. -/
def Input.data (input : Input) : Ptr := input.slot input.count + 8
def Input.len (input : Input) : UInt64 := input.start.readU64 (input.slot input.count)

theorem Indexed.begun (laid : input.Laid) (x : Indexed input input.count s) {infos : Ptr} (buffer : infos.toNat = inner)
    (stack : s'.stackSp.toNat = inner) (same : Same (fun _ => True) s s') (solana : s'.cpiHandler = s.cpiHandler) :
    Begun input infos input.data input.len s' := by
  have handed := x.handed.trans (same.sub fun _ _ => trivial)
  have low := laid.low (Nat.le_refl input.count)
  have fits := laid.fits
  unfold Input.finish at fits
  have at_ : input.data.toNat = (input.slot input.count).toNat + 8 := add_nat (by simp only [UInt64.reduceToNat]; omega)
  have long : input.len.toNat = input.dataSize := rfl
  refine ⟨⟨⟨fun i h => ?_, fun _ => Nat.le_add_right _ _, fun {acc} has => ?_, fun {acc} has y a b => ?_, stack,
      by decide, ?_⟩,
    laid, x.small⟩, ⟨Nat.le_of_eq buffer.symm, by rw [buffer]; decide⟩, handed, fun sizes sp => ?_, ?_,
    fun {acc} has => ?_⟩
  · rw [← x.table i h, accountAt, accountAt, same.readU32 ⟨by
      have := x.small
      rw [table_at (by omega)]; omega, fun _ _ _ => trivial⟩]
  · have b := laid.bounds has
    have : (acc + 80).toNat = acc.toNat + 80 := by place
    exact congrArg UInt64.toNat (handed.readU64 ⟨by omega, fun y _ _ => by unfold Handed; omega⟩)
  · have := laid.bounds has
    exact handed.mem y (by unfold Handed; omega)
  · exact solana.trans x.wrote.solana
  · exact ⟨by omega, _, _, .instruction, by omega, by unfold Input.finish; omega⟩
  · exact ⟨by omega, fun y _ _ => by unfold Handed; omega⟩
  · rw [at_]; exact Nat.le_trans (laid.before has) (Nat.le_add_right _ _)

theorem requireShape_safe {count len accounts size : UInt64} :
    Safe input (requireShape count len accounts size) s fun _ s' => s = s' ∧ count = accounts ∧ len = size :=
  .check fun a => Safe.require.imp fun _ _ ⟨e, b⟩ => ⟨e, beq_iff_eq.mp a, beq_iff_eq.mp b⟩

/-- **The program stays inside its memory, and does only this.** `s` is the moment its accounts are found: all that
Solana handed over is still as it was, and no call was made. -/
theorem entrypoint_safe (laid : input.Laid) :
    Safe input (entrypoint inputStart) input.start fun _ s' =>
      ∃ infos s, Begun input infos input.data input.len s ∧ Did input infos input.data input.len s s' := by
  have low := laid.low (Nat.le_refl input.count)
  have fits := laid.fits
  unfold Input.finish at fits
  have first : inputStart + 8 = input.slot (0 : UInt64).toNat := laid.first.symm
  unfold entrypoint loadU64 loadU8 stackAlloc
  rw [first]
  simp only [UInt64.add_zero]
  refine .load64 ⟨by decide, _, _, .count, by decide, by decide⟩ <| .check fun few => ?_
  refine (index_safe laid rfl (UInt64.le_iff_toNat_le.mp (of_decide_eq_true few))
    ⟨⟨.refl, rfl, rfl⟩, fun _ h => absurd h (Nat.not_lt_zero _), by decide⟩
      (Nat.zero_le _)).bind
    fun accountsEnd s₁ ⟨e, x⟩ => ?_
  subst e
  refine .load64 ⟨by omega, _, _, .instruction, by omega, by unfold Input.finish; omega⟩ ?_
  rw [show s₁.readU64 (input.slot input.count) = input.len from x.handed.readU64
      ⟨by omega, fun y _ _ => by unfold Handed; omega⟩]
  have starts : Safe input (rawStackAlloc infosSize) s₁ fun infos s₂ => Begun input infos input.data input.len s₂ ∧
      s₁.cpiCalls = s₂.cpiCalls := by
    have stack : s₁.stackSp.toNat = stackTop := (congrArg UInt64.toNat x.wrote.stack).trans laid.stack
    have down : (s₁.stackSp - 3584).toNat = inner := by
      rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by rw [stack]; decide)), stack]; rfl
    refine ⟨.stack (by rw [stack]; decide), fun h => ?_⟩
    cases h
    exact ⟨x.begun laid down down ⟨fun _ _ => rfl, rfl⟩ rfl, rfl⟩
  refine starts.bind fun infos s ⟨g, _⟩ => ?_
  have tag := (g.within (size input.start) inner).part 0 1 (by change 0 + 1 ≤ _; omega)
  rw [UInt64.add_zero] at tag
  refine .load8 (g.ready.allow tag) ?_
  split
  case isTrue is =>
    refine .check fun many => .check fun long => ?_
    refine (swap_safe g rfl (UInt64.lt_iff_toNat_lt.mp (of_decide_eq_true many))
        (UInt64.lt_iff_toNat_lt.mp (of_decide_eq_true long))).imp ?_
    exact fun _ _ ⟨_, _, _, _, _, _, _, _, _, h⟩ =>
      ⟨infos, s, g, .swap (beq_iff_eq.mp is) (UInt64.lt_iff_toNat_lt.mp (of_decide_eq_true many)) h⟩
  have shaped : ∀ {accounts size : UInt64} {m : SolanaM Unit} {Q : SvmState → Prop},
      (input.count = accounts.toNat → input.len = size → Safe input m s fun _ s' => Q s') →
      (∀ {s'}, input.count = accounts.toNat → m s = .ok () s' → Q s' → Did input infos input.data input.len s s') →
      Safe input (requireShape (input.start.readU64 inputStart) input.len accounts size >>= fun _ => m) s fun _ s' =>
        ∃ infos s, Begun input infos input.data input.len s ∧ Did input infos input.data input.len s s' :=
    fun safe did => requireShape_safe.bind fun _ _ ⟨e, count, long⟩ => by
      subst e
      have count := congrArg UInt64.toNat count
      have safe := safe count long
      exact ⟨safe.1, fun ran => ⟨infos, _, g, did count ran (safe.2 ran)⟩⟩
  split
  case isTrue is => exact shaped (approve_safe g) (.approve (beq_iff_eq.mp is))
  split
  case isTrue is => exact shaped (fun count _ => revoke_safe g count) (.revoke (beq_iff_eq.mp is))
  split
  case isTrue is =>
    refine .check fun many => .check fun long => ?_
    exact (withdraw_safe g rfl (UInt64.le_iff_toNat_le.mp (of_decide_eq_true many)) (beq_iff_eq.mp long)).imp
      fun _ _ h => ⟨infos, s, g, .withdraw (beq_iff_eq.mp is) h⟩
  split
  case isTrue is => exact shaped (fun count _ => close_safe g count) (.close (beq_iff_eq.mp is))
  split
  case isTrue is => exact shaped (list_safe g) (.list (beq_iff_eq.mp is))
  exact ⟨.fail, fun h => by cases h⟩

/-! ## The assumptions can be met -/

/-- One account, passed twice, and no data. Any program called succeeds and does nothing. -/
def smallest : Input where
  start :=
    { mem := fun x => if x = inputStart then 2 else if x = inputStart + 8 then ABI.nonDupMarker else 0
      cpiHandler := fun mem _ => (0, mem) }
  slot
    | 0 => inputStart + 8
    | 1 => inputStart + 8 + 10336
    | _ => inputStart + 8 + 10336 + 8

/-- `Input.Laid` does not contradict itself, so what rests on it says something. -/
theorem laid_example : smallest.Laid := by
  have count : smallest.count = 2 := by decide
  have one : ∀ {acc}, smallest.Has acc → acc = inputStart + 8 := fun ⟨i, few, first, at_⟩ => by
    rw [count] at few
    match i with
    | 0 => exact at_
    | 1 => exact absurd first (by unfold Input.First; decide)
  refine ⟨rfl, rfl, fun i few first => ?_, fun i few other => ?_, fun a b _ => (one a).trans (one b).symm, by decide,
      fun a k => ?_, ?_⟩
  · rw [count] at few
    match i with
    | 0 => decide
    | 1 => exact absurd first (by unfold Input.First; decide)
  · rw [count] at few
    match i with
    | 0 => exact absurd (by unfold Input.First; decide) other
    | 1 => exact ⟨by decide, by decide, by unfold Input.First; decide⟩
  · rw [one a] at k; exact absurd k (by decide)
  · exact fun _ _ _ _ a b => ⟨a, b⟩

end Vault
