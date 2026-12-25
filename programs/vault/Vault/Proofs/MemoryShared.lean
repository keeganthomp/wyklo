import Vault.Proofs.MemoryParts

/-! # The parts that several instructions share -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}
  {infos program data : Ptr} {len : UInt64}

/-- The bytes that Solana handed over: the accounts and the instruction's data. -/
def Handed (x : UInt64) : Prop := 0x400000000 ≤ x.toNat

theorem keys_handed {acc : AccountView} (laid : input.Laid) (has : input.Has acc) : Covers Handed acc.keyPtr 32 := by
  have b := laid.bounds has
  have : acc.keyPtr.toNat = acc.toNat + 8 := by place
  exact ⟨by omega, fun x _ _ => by unfold Handed; omega⟩

theorem owner_handed {acc : AccountView} (laid : input.Laid) (has : input.Has acc) : Covers Handed acc.ownerPtr 32 := by
  have b := laid.bounds has
  have : acc.ownerPtr.toNat = acc.toNat + 40 := by place
  exact ⟨by omega, fun x _ _ => by unfold Handed; omega⟩

theorem offset_field {acc : AccountView} {k : UInt64} : acc + (ABI.accDataOffset + k) = field acc k :=
  (UInt64.add_assoc acc _ k).symm

theorem field_handed {acc : AccountView} (laid : input.Laid) (has : input.Has acc) (k : UInt64) (n : Nat)
    (h : k.toNat + n ≤ 2 ^ 32 := by decide) : Covers Handed (field acc k) n := by
  have b := laid.bounds has
  have : (field acc k).toNat = acc.toNat + 88 + k.toNat := by unfold field; place
  exact ⟨by omega, fun x _ _ => by unfold Handed; omega⟩

theorem requireDirectCall_inside {instructions : AccountView} {programId : Ptr} (r : Ready input sizes sp s)
    (fresh : Same Handed input.start s) (has : input.Has instructions) (self : Within input sizes sp programId 32) :
    Inside input (requireDirectCall instructions programId) s := by
  suffices Safe input (requireDirectCall instructions programId) s fun _ _ => True from this.1
  have b := r.laid.bounds has
  have covers : ∀ (k : UInt64) (n : Nat), k.toNat + n ≤ 2 ^ 32 → Covers Handed (instructions + k) n := fun k n h => by
    have : (instructions + k).toNat = instructions.toNat + k.toNat := add_nat (by omega)
    exact ⟨by omega, fun x _ _ => by unfold Handed; omega⟩
  have long : s.readU64 (instructions + 80) = input.start.readU64 (instructions + 80) :=
    fresh.readU64 (covers 80 8 (by decide))
  have room : size input.start instructions = sizes instructions := by
    rw [← r.sizes has]; unfold size; rw [long]
  unfold requireDirectCall loadU16
  refine r.is (has.header r.laid _ 32) fun _ known => .check fun yes => ?_
  have form := r.laid.instructions has ((r.keys has).symm.trans (known yes))
  obtain ⟨least, start, program⟩ := form
  rw [room] at least start program
  have fits := r.fits has
  -- Any place in the list, as the program reaches it.
  have at_ : ∀ k : UInt64, k.toNat ≤ sizes instructions →
      (instructions.dataPtr + k).toNat = instructions.toNat + 88 + k.toNat := fun k h => by
    unfold AccountView.dataPtr
    rw [add_nat, add_nat] <;> simp only [ABI.accDataOffset, UInt64.reduceToNat, UInt64.toNat_add] <;> omega
  have inList : ∀ (k : UInt64) (n : Nat), k.toNat + n ≤ sizes instructions →
      Within input sizes sp (instructions.dataPtr + k) n := fun k n h => by
    have := at_ k (by omega)
    exact ⟨by omega, _, _, .data has, by omega, by omega⟩
  have read : ∀ k : UInt64, k.toNat + 2 ≤ sizes instructions →
      s.readU16 (instructions.dataPtr + k) = input.start.readU16 (instructions.dataPtr + k) := fun k h => by
    have := at_ k (by omega)
    exact fresh.readU16 ⟨by omega, fun x _ _ => by unfold Handed; omega⟩
  refine r.length has fun len e => ?_
  have tail : (len - 2).toNat = sizes instructions - 2 := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by rw [e]; exact least)), e]; rfl
  have same : len = input.start.readU64 (instructions + 80) :=
      UInt64.toNat_inj.mp (by rw [e, ← long]; exact (r.sizes has).symm)
  rw [← same] at start program
  dsimp only at program
  generalize hi : input.start.readU16 (instructions.dataPtr + (len - 2)) = index at start program
  have second : (2 + index.toUInt64 * 2 : UInt64).toNat = 2 + index.toNat * 2 := by
    have := index.toNat_lt
    simp only [UInt64.toNat_add, UInt64.toNat_mul, UInt16.toNat_toUInt64, UInt64.reduceToNat]; omega
  generalize hs : input.start.readU16 (instructions.dataPtr + (2 + index.toUInt64 * 2)) = start_ at program
  generalize ha : input.start.readU16 (instructions.dataPtr + start_.toUInt64) = accounts at program
  have third : (start_.toUInt64 : UInt64).toNat = start_.toNat := UInt16.toNat_toUInt64 _
  refine .load16 (r.allow (inList _ 2 (by omega))) ?_
  rw [read _ (by omega), hi]
  refine .load16 (r.allow (inList _ 2 (by omega))) ?_
  rw [read _ (by omega), hs]
  dsimp only
  rw [UInt64.add_zero]
  refine .load16 (r.allow (inList _ 2 (by omega))) ?_
  rw [read _ (by omega), ha]
  rw [UInt64.add_assoc, UInt64.add_assoc]
  have last : (start_.toUInt64 + (2 + accounts.toUInt64 * 33) :
      UInt64).toNat = start_.toNat + 2 + accounts.toNat * 33 := by
    have := accounts.toNat_lt; have := start_.toNat_lt
    simp only [UInt64.toNat_add, UInt64.toNat_mul, UInt16.toNat_toUInt64, UInt64.reduceToNat]; omega
  exact r.compare (inList _ 32 (by omega)) self fun _ => .last

/-! ## Asking for a call -/

/-- `x` is not in an account that was passed as writable. -/
def Untouched (input : Input) (pass : Passing) (n : Nat) (x : UInt64) : Prop :=
  ∀ acc, CanWrite pass n acc → x.toNat < acc.toNat + 40 ∨ acc.toNat + 88 + input.room acc ≤ x.toNat

/-- From `s` to `s'` one call was made. This is what it said, and of what Solana handed over only the accounts it was
given as writable can have changed. -/
structure Asked (input : Input) (pass : Passing) (n : Nat) (program : Key) (data : List UInt8) (s s' : SvmState) :
    Prop where
  kept : ∀ x, Handed x → Untouched input pass n x → s'.mem x = s.mem x
  made : ∃ call, s'.cpiCalls = s.cpiCalls ++ [call] ∧ Asks call program (pass.accounts input n) data

theorem Called.asked {pass : Passing} {program : Key} {data : List UInt8} {s₁ s' : SvmState} (b : Buffer infos sp)
    (c : Called input infos pass n program data s₁ s') (same : Same Handed s s₁) :
    Asked input pass n program data s s' := by
  have := b.high
  refine ⟨fun x h u => (c.kept x ⟨?_, ?_, ?_, u⟩).trans (same.mem x h), by rw [← same.calls]; exact c.made⟩ <;>
    unfold Handed at h <;> unfold Outside
  · omega
  · rw [header_nat]; omega
  · rw [metas_nat]; omega

theorem Wrote.handed {s' : SvmState} (w : Wrote p n s s') (h : p.toNat + n ≤ 0x400000000) : Same Handed s s' :=
  w.toSame.sub fun x k => by unfold Handed at k; unfold Outside; omega

theorem Kept.handed {s' : SvmState} (h : Same Kept s s') : Same Handed s s' :=
  h.sub fun x k => by unfold Handed at k; unfold Kept; omega

abbrev seedsAt : Ptr := Memory.seeds inputStart
abbrev programAt : Ptr := Memory.program inputStart
abbrev dataAt : Ptr := Memory.data inputStart
theorem seeds_nat : seedsAt.toNat = heapStart + 0x140 := rfl
theorem program_nat : programAt.toNat = heapStart + 0x170 := rfl
theorem data_nat : dataAt.toNat = heapStart + 0x190 := rfl

theorem seeds_safe {a b c d : UInt64} (r : Ready input sizes sp s) :
    Safe input (CPI.writePdaSignerSeeds2 seedsAt a b c d) s fun _ s' => Ready input sizes sp s' ∧
        Wrote seedsAt 48 s s' := by
  have free : Free input sizes sp seedsAt 48 := free_scratch 0x130 48
  have at_ : ∀ k : UInt64, k.toNat ≤ 8 → Free input sizes sp (seedsAt + 32 + k) 8 := fun k h => by
    rw [UInt64.add_assoc]
    refine free.part r _ 8 ?_
    rw [UInt64.toNat_add]; simp only [UInt64.reduceToNat]; omega
  have w : ∀ {s : SvmState} (k v : UInt64), k.toNat ≤ 8 → Ready input sizes sp s →
      Writes input sizes sp seedsAt 48 (rawStoreU64 (seedsAt + 32 + k) v) s := fun k v h r => by
    refine (r.store64 (at_ k h)).imp fun _ _ ⟨r, w⟩ => ⟨r, w.widen ?_ ?_⟩ <;> rw [UInt64.add_assoc, add_nat] <;>
      rw [seeds_nat] <;> simp only [UInt64.toNat_add, UInt64.reduceToNat] <;> omega
  unfold CPI.writePdaSignerSeeds2 storeU64
  refine Safe.bind (r.put64 free 0) fun _ _ ⟨r, w₁⟩ => Safe.bind (r.put64 free 8) fun _ _ ⟨r, w₂⟩ => ?_
  refine Safe.bind (r.put64 free 16) fun _ _ ⟨r, w₃⟩ => Safe.bind (r.put64 free 24) fun _ _ ⟨r, w₄⟩ => ?_
  refine Safe.bind (w 0 _ (by decide) r) fun _ _ ⟨r, w₅⟩ => Safe.bind (w 8 _ (by decide) r) fun _ _ ⟨r, w₆⟩ => ?_
  exact .any ⟨r, w₁.trans (w₂.trans (w₃.trans (w₄.trans (w₅.trans w₆))))⟩

theorem signAsVault_safe {owner bump : Ptr} (r : Ready input sizes sp s) :
    Writes input sizes sp seedsAt 48 (Memory.signAsVault inputStart owner bump) s :=
  Safe.bind (seeds_safe r) fun _ _ h => .any h

/-- Room for the call's data. -/
theorem free_data (k : UInt64) (n : Nat) (h : k.toNat + n ≤ 0x80 := by decide) : Free input sizes sp (dataAt + k) n :=
    by
  have : (dataAt + k).toNat = _ := add_nat (by rw [data_nat]; omega)
  rw [data_nat] at this
  exact .heap (by omega) (by omega)

/-- Writing the next `l` bytes of the call's data. -/
theorem Filled.more {s₀ : SvmState} {bytes more : List UInt8} {m : SolanaM Unit}
    (f : Filled input sizes sp (Outside dataAt 0x80) dataAt s₀ n bytes s) (k : UInt64) (l : Nat)
    (w : Puts input sizes sp (dataAt + k) more m s) (h : n = k.toNat := by rfl) (long : more.length = l := by rfl)
    (top : k.toNat + l ≤ 0x80 := by decide) :
    Safe input m s fun _ s' => Filled input sizes sp (Outside dataAt 0x80) dataAt s₀ (n + l) (bytes ++ more) s' :=
  f.puts k l h long (by rw [data_nat]; omega) (fun x k => by unfold Outside at k; omega) w

theorem Ready.empty (r : Ready input sizes sp s) : Filled input sizes sp (Outside dataAt 0x80) dataAt s 0 [] s :=
    ⟨r, .refl, rfl⟩

theorem data_handed (x : UInt64) (h : Handed x) : Outside dataAt 0x80 x := by
  unfold Handed at h; unfold Outside; rw [data_nat]; omega

/-- The program's address and the data come before the descriptions, and clear of the call's header. -/
theorem before_descriptions (few : 0 < n) (low : heapStart + 0x138 ≤ p.toNat) (high : p.toNat + n ≤ heapStart + 0x210) :
    Covers Kept p n := ⟨by omega, fun x _ _ => by unfold Kept; omega⟩
theorem program_kept : Covers Kept programAt 32 := before_descriptions (by decide) (by rw [program_nat]; decide)
    (by rw [program_nat]; decide)
theorem data_kept (k : Nat) (h : k ≤ 0x80) (few : 0 < k) : Covers Kept dataAt k :=
  before_descriptions few (by rw [data_nat]; decide) (by rw [data_nat]; omega)

/-- Since `s₀`, the first `n` accounts of the next call were described, and nothing else was touched. -/
structure Describing (input : Input) (sizes : AccountView → Nat) (sp : Nat) (infos : Ptr) (pass : Passing)
    (s₀ : SvmState) (n : Nat)
    (s : SvmState) : Prop where
  ready : Ready input sizes sp s
  described : Described input s infos pass n
  kept : Same Kept s₀ s

theorem Ready.describe {pass : Passing} (r : Ready input sizes sp s) : Describing input sizes sp infos pass s 0 s :=
  ⟨r, fun _ h => absurd h (Nat.not_lt_zero _), .refl⟩

/-- Passing the next account. -/
theorem Describing.pass {pass : Passing} {s₀ : SvmState} (d : Describing input sizes sp infos pass s₀ n s)
    (b : Buffer infos sp)
    {i : UInt64} {acc : AccountView} {w g : UInt8} (has : input.Has acc) (same : pass n = ⟨acc, w, g⟩ := by rfl)
    (few : n < 64 := by decide) (hi : i.toNat = n := by rfl) :
    Safe input (Memory.pass inputStart infos i acc w g) s fun _ s' =>
        Describing input sizes sp infos pass s₀ (n + 1) s' := by
  refine (pass_safe d.ready b few hi has).imp fun _ s' ⟨r, slot, beside⟩ =>
      ⟨r, ?_, d.kept.trans (beside.sub (Kept.beside b few))⟩
  exact d.described.next d.ready b.high few (by rw [same]; exact has) (by rw [same]; exact ⟨r, slot, beside⟩)

/-- One account to a call, as `create` does. -/
def creating (acc : AccountView) : Passing := fun _ => ⟨acc, 1, 1⟩

/-- The System program's instruction to create an account of `size` bytes that belongs to `program`. -/
def creation (size : UInt64) (program : Key) : List UInt8 :=
  half 13 ++ littleEndian 0 ++ littleEndian size ++ program.bytes

theorem create_safe {acc : AccountView} {size_ : UInt64} {programId : Ptr} (r : Ready input sizes sp s)
    (b : Buffer infos sp)
    (has : input.Has acc) (self : Within input sizes sp programId 32) (h : Covers Handed programId 32) :
    Safe input (Memory.create inputStart infos acc size_ programId) s fun _ s' =>
      Ready input (size s') sp s' ∧ size s' acc = size_.toNat ∧
      Asked input (creating acc) 1 zeroKey (creation size_ (key s programId)) s s' := by
  unfold Memory.create storeU32 storeU64
  refine .read isSigner_reads (isSigner_inside r has) fun _ _ => .check fun _ => ?_
  refine (setKey_safe (p := programAt) r (free_scratch 0x160 32)).bind fun _ s₁ ⟨r₁, w₁, k₁⟩ => ?_
  refine (r₁.empty.more 0 4 (r₁.puts32 (free_data 0 4))).bind fun _ _ f => ?_
  refine (f.more 4 8 (f.ready.puts64 (free_data 4 8))).bind fun _ _ f => ?_
  refine (f.more 12 8 (f.ready.puts64 (free_data 12 8))).bind fun _ s₂ f => ?_
  have far : 0x400000000 ≤ programId.toNat := h.2 programId (Nat.le_refl _) (by omega)
  have p₁ := w₁.handed (by rw [program_nat]; decide)
  refine (f.more 20 32 (copy_puts f.ready (free_data 20 32) self
    (.inl (by rw [add_nat] <;> rw [data_nat] <;> simp only [UInt64.reduceToNat] <;> omega)))).bind fun _ s₃ f' => ?_
  rw [f.kept.key (h.sub data_handed), p₁.key h] at f'
  refine (f'.ready.describe.pass (pass := creating acc) b has).bind fun _ s₄ d => ?_
  have clear := fun {q : Ptr} {n : Nat} (c : Covers Kept q n) (h : heapStart + 0x138 ≤ q.toNat) =>
      header_covers c (.inr h)
  refine (call_safe d.ready b (n := 1) (by decide) rfl d.described (clear program_kept (by rw [program_nat]; decide))
    (clear (data_kept 52 (by decide) (by decide)) (by rw [data_nat]; decide))).bind fun _ s₅ ⟨r₅, c⟩ => ?_
  refine r₅.length has fun len e => Safe.require.imp fun _ _ ⟨e', yes⟩ => ?_
  subst e'
  have all : Same Handed s s₄ := p₁.trans ((f'.kept.sub data_handed).trans (Kept.handed d.kept))
  refine ⟨r₅, by rw [← beq_iff_eq.mp yes]; exact e.symm, ?_⟩
  have asked := c.asked b all
  have pk : key s₄ programAt = zeroKey := by
    rw [d.kept.key program_kept, f'.kept.key (outside_covers (by rw [program_nat]; decide)
        (by rw [program_nat, data_nat]; decide)), k₁]
  have db : memReadBytes s₄.mem dataAt 52 = creation size_ (key s programId) := by
    rw [bytes_same d.kept.mem (data_kept 52 (by decide) (by decide))]
    exact f'.holds
  rwa [pk, show (52 : UInt64).toNat = 52 from rfl, db] at asked

end Vault
