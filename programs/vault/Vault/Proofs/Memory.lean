import Vault.Proofs.Inside
import Vault.Proofs.Price

/-!
# The program never reads or writes outside its memory

Every part of the program, from the smallest up to the entry point, with what it needs to be true before it runs.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}

/-! ## Places -/

theorem Within.part (h : Within input sizes sp p n) (k : UInt64) (m : Nat) (fits : k.toNat + m ≤ n := by decide) :
    Within input sizes sp (p + k) m := by
  obtain ⟨wrap, start, stop, region, low, high⟩ := h
  have : (p + k).toNat = p.toNat + k.toNat := by rw [UInt64.toNat_add, Nat.mod_eq_of_lt]; omega
  exact ⟨by omega, start, stop, region, by omega, by omega⟩

theorem Within.start (h : Within input sizes sp p n) (m : Nat) (fits : m ≤ n := by decide) :
    Within input sizes sp p m := by
  obtain ⟨wrap, start, stop, region, low, high⟩ := h
  exact ⟨by omega, start, stop, region, by omega, by omega⟩

/-- Work out where addresses are. -/
macro "place" : tactic => `(tactic| (
  try simp only [field, AccountView.dataPtr, AccountView.ownerPtr, AccountView.keyPtr, ABI.accDataOffset,
    ABI.accOwnerOffset, ABI.accLamportsOffset, ABI.accKeyOffset, ABI.accDataLenOffset, ABI.accIsSignerOffset,
    ABI.accIsWritableOffset, ABI.accIsExecutableOffset, UInt64.toNat_add, UInt64.reduceToNat]
  omega))

/-- In an account's header. -/
theorem Input.Has.header {acc : AccountView} (has : input.Has acc) (laid : input.Laid) (k : UInt64) (n : Nat)
    (h : k.toNat + n ≤ 88 := by decide) : Within input sizes sp (acc + k) n := by
  have := laid.bounds has
  exact ⟨by place, _, _, .header has, by place, by place⟩

/-- In an account's data, as `field` finds it. -/
theorem Input.Has.field {acc : AccountView} (has : input.Has acc) (laid : input.Laid) (k : UInt64) (n : Nat)
    (h : k.toNat + n ≤ sizes acc) (small : k.toNat + n ≤ 2 ^ 32 := by decide) :
    Within input sizes sp (field acc k) n := by
  have := laid.bounds has
  exact ⟨by place, _, _, .data has, by place, by place⟩

/-- In an account's data, as `readDataU64` finds it. -/
theorem Input.Has.data {acc : AccountView} (has : input.Has acc) (laid : input.Laid) (k : UInt64) (n : Nat)
    (h : k.toNat + n ≤ sizes acc) (small : k.toNat + n ≤ 2 ^ 32 := by decide) :
    Within input sizes sp (acc + (ABI.accDataOffset + k)) n := by
  have := laid.bounds has
  exact ⟨by place, _, _, .data has, by place, by place⟩

theorem Input.Has.freeField {acc : AccountView} (has : input.Has acc) (laid : input.Laid) (k : UInt64) (n : Nat)
    (h : k.toNat + n ≤ sizes acc) (small : k.toNat + n ≤ 2 ^ 32 := by decide) :
    Free input sizes sp (Vault.field acc k) n := by
  have := laid.bounds has
  exact .data has (by place) (by place)

theorem Input.Has.freeData {acc : AccountView} (has : input.Has acc) (laid : input.Laid) (k : UInt64) (n : Nat)
    (h : k.toNat + n ≤ sizes acc) (small : k.toNat + n ≤ 2 ^ 32 := by decide) :
    Free input sizes sp (acc + (ABI.accDataOffset + k)) n := by
  have := laid.bounds has
  exact .data has (by place) (by place)

/-- In the scratch space, after the table of accounts. -/
theorem free_scratch (k : UInt64) (n : Nat) (low : 0x100 ≤ k.toNat := by decide)
    (high : k.toNat + n ≤ 0x7ff0 := by decide) : Free input sizes sp (Memory.scratch inputStart k) n := by
  have : (Memory.scratch inputStart k).toNat = 0x300000010 + k.toNat := by
    unfold Memory.scratch
    rw [show inputStart - 0xfffffff0 = 0x300000010 from rfl, UInt64.toNat_add]
    place
  exact .heap (by omega) (by omega)

/-- What every part that writes needs: where everything is, and that it has not been disturbed. -/
structure Ready (input : Input) (sizes : AccountView → Nat) (sp : Nat) (s : SvmState) : Prop extends
    Fine input sizes sp s where
  laid : input.Laid
  small : input.count ≤ 64

theorem Ready.keys {acc : AccountView} (r : Ready input sizes sp s) (has : input.Has acc) :
    key s acc.keyPtr = key input.start acc.keyPtr := by
  obtain ⟨same, wrap⟩ := r.head r.laid has
  have b := r.laid.bounds has
  have : acc.keyPtr.toNat = acc.toNat + 8 := by place
  exact same.key ⟨by omega, fun x _ _ => by omega⟩

/-- Whether an account signed, and whether it can be written to. -/
theorem Ready.flag {acc : AccountView} (r : Ready input sizes sp s) (has : input.Has acc) (k : UInt64)
    (h : k.toNat < 8 := by decide) : s.readU8 (acc + k) = input.start.readU8 (acc + k) := by
  obtain ⟨same, wrap⟩ := r.head r.laid has
  have b := r.laid.bounds has
  have : (acc + k).toNat = acc.toNat + k.toNat := by rw [UInt64.toNat_add, Nat.mod_eq_of_lt]; omega
  exact same.readU8 ⟨by omega, fun x _ _ => by omega⟩

theorem Free.part (h : Free input sizes sp p n) (r : Ready input sizes sp s) (k : UInt64) (m : Nat)
    (fits : k.toNat + m ≤ n := by decide) : Free input sizes sp (p + k) m := by
  have sum : p.toNat + n < 2 ^ 64 := (h.within r.laid r.fits).1
  have : (p + k).toNat = p.toNat + k.toNat := by rw [UInt64.toNat_add, Nat.mod_eq_of_lt]; omega
  cases h with
  | heap => exact .heap (by omega) (by omega)
  | stack => exact .stack (by omega) (by omega)
  | data has => exact .data has (by omega) (by omega)
  | header has => exact .header has (by omega) (by omega)

/-! ## The smallest parts -/

/-- `m` stays inside memory, and `Q` holds if it succeeds. -/
def Safe (input : Input) {α : Type} (m : SolanaM α) (s : SvmState) (Q : α → SvmState → Prop) : Prop :=
  Inside input m s ∧ ∀ {a s'}, m s = .ok a s' → Q a s'

theorem Safe.bind {α β : Type} {m : SolanaM α} {f : α → SolanaM β} {Q : α → SvmState → Prop}
    {R : β → SvmState → Prop} (a : Safe input m s Q) (b : ∀ x s', Q x s' → Safe input (f x) s' R) :
    Safe input (m >>= f) s R :=
  ⟨.bind a.1 fun e => (b _ _ (a.2 e)).1, fun h => by step e h; exact (b _ _ (a.2 e)).2 h⟩

theorem Safe.imp {α : Type} {m : SolanaM α} {Q R : α → SvmState → Prop} (a : Safe input m s Q)
    (i : ∀ x s', Q x s' → R x s') : Safe input m s R := ⟨a.1, fun h => i _ _ (a.2 h)⟩

theorem Safe.pure {α : Type} {a : α} : Safe input (pure a) s fun b s' => s = s' ∧ b = a :=
  ⟨.pure, fun h => by cases h; exact ⟨rfl, rfl⟩⟩

/-- For a part that only reads, what `Reads` says of it and that it stays inside memory are all there is. -/
theorem Safe.reads {α : Type} {m : SolanaM α} {P : SvmState → α → Prop} (r : Reads m P) (i : Inside input m s) :
    Safe input m s fun a s' => s = s' ∧ P s a := ⟨i, r.ok⟩

theorem Safe.require {c : Bool} {e : UInt64} : Safe input (SolanaM.require c e) s fun _ s' => s = s' ∧ c = true :=
  .reads Reads.require .require

/-! Steps that read. What follows one may use what it found. -/

section
variable {β : Type} {R : β → SvmState → Prop}

theorem Safe.load8 {f : UInt8 → SolanaM β} (a : Allowed input s p 1) (h : Safe input (f (s.readU8 p)) s R) :
    Safe input (rawLoadU8 p >>= f) s R := .bind (.reads .load8 (.load8 a)) fun _ _ ⟨e, v⟩ => e ▸ v ▸ h
theorem Safe.load16 {f : UInt16 → SolanaM β} (a : Allowed input s p 2) (h : Safe input (f (s.readU16 p)) s R) :
    Safe input (rawLoadU16 p >>= f) s R := .bind (.reads .load16 (.load16 a)) fun _ _ ⟨e, v⟩ => e ▸ v ▸ h
theorem Safe.load32 {f : UInt32 → SolanaM β} (a : Allowed input s p 4) (h : Safe input (f (s.readU32 p)) s R) :
    Safe input (rawLoadU32 p >>= f) s R := .bind (.reads .load32 (.load32 a)) fun _ _ ⟨e, v⟩ => e ▸ v ▸ h
theorem Safe.load64 {f : UInt64 → SolanaM β} (a : Allowed input s p 8) (h : Safe input (f (s.readU64 p)) s R) :
    Safe input (rawLoadU64 p >>= f) s R := .bind (.reads .load64 (.load64 a)) fun _ _ ⟨e, v⟩ => e ▸ v ▸ h

theorem Safe.check {c : Bool} {e : UInt64} {f : Unit → SolanaM β} (h : c = true → Safe input (f ()) s R) :
    Safe input (SolanaM.require c e >>= f) s R := .bind .require fun _ _ ⟨e, v⟩ => e ▸ h v

theorem Safe.any {a : β} (h : R a s) : Safe input (Pure.pure a) s R :=
  Safe.pure.imp fun _ _ ⟨e, v⟩ => e ▸ v ▸ h
end

theorem pubkeyEq_inside (a : Allowed input s p 32) (b : Allowed input s q 32) : Inside input (pubkeyEq p q) s := by
  suffices Safe input (pubkeyEq p q) s fun _ _ => True from this.1
  unfold pubkeyEq
  refine .load64 (a.start 8) <| .load64 (b.start 8) ?_
  split
  · exact .any trivial
  refine .load64 (a.part 8 8) <| .load64 (b.part 8 8) ?_
  split
  · exact .any trivial
  refine .load64 (a.part 16 8) <| .load64 (b.part 16 8) ?_
  split
  · exact .any trivial
  exact .load64 (a.part 24 8) <| .load64 (b.part 24 8) <| .any trivial

theorem keyIs_inside {k : Key} (a : Allowed input s p 32) : Inside input (keyIs p k) s := by
  suffices Safe input (keyIs p k) s fun _ _ => True from this.1
  unfold keyIs loadU64
  refine .load64 (a.part 0 8) ?_
  split
  · exact .any trivial
  refine .load64 (a.part 8 8) ?_
  split
  · exact .any trivial
  refine .load64 (a.part 16 8) ?_
  split
  · exact .any trivial
  exact .load64 (a.part 24 8) <| .any trivial

theorem Ready.wrote {s' : SvmState} (r : Ready input sizes sp s) (free : Free input sizes sp p n)
    (w : Wrote p n s s') : Ready input sizes sp s' := ⟨r.toFine.wrote r.laid r.small free w, r.laid, r.small⟩

theorem Ready.store8 {v : UInt8} (r : Ready input sizes sp s) (free : Free input sizes sp p 1) :
    Safe input (rawStoreU8 p v) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 1 s s' :=
  ⟨.store8 (r.allow (free.within r.laid r.fits)), fun h => by cases h; exact ⟨r.wrote free .store8, .store8⟩⟩

theorem Ready.store32 {v : UInt32} (r : Ready input sizes sp s) (free : Free input sizes sp p 4) :
    Safe input (rawStoreU32 p v) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 4 s s' := by
  have := (free.within r.laid r.fits).1
  exact ⟨.store32 (r.allow (free.within r.laid r.fits)),
    fun h => by cases h; exact ⟨r.wrote free (.store32 (by omega)), .store32 (by omega)⟩⟩

theorem Ready.store64 {v : UInt64} (r : Ready input sizes sp s) (free : Free input sizes sp p 8) :
    Safe input (rawStoreU64 p v) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 8 s s' := by
  have := (free.within r.laid r.fits).1
  exact ⟨.store64 (r.allow (free.within r.laid r.fits)),
    fun h => by cases h; exact ⟨r.wrote free (.store64 (by omega)), .store64 (by omega)⟩⟩

/-- `n` bytes at `p` were written to, and nothing else changed. -/
abbrev Writes (input : Input) (sizes : AccountView → Nat) (sp : Nat) (p : Ptr) (n : Nat) (m : SolanaM Unit)
    (s : SvmState) : Prop := Safe input m s fun _ s' => Ready input sizes sp s' ∧ Wrote p n s s'

section
variable {m : SolanaM Unit} {f : Unit → SolanaM Unit}

theorem Writes.bind (a : Writes input sizes sp p n m s)
    (b : ∀ s', Ready input sizes sp s' → Writes input sizes sp p n (f ()) s') :
    Writes input sizes sp p n (m >>= f) s :=
  Safe.bind a fun _ _ h => (b _ h.1).imp fun _ _ g => ⟨g.1, h.2.trans g.2⟩

theorem Writes.widen {k : UInt64} {l : Nat} (a : Writes input sizes sp (p + k) l m s)
    (wrap : p.toNat + n < 2 ^ 64) (fits : k.toNat + l ≤ n) : Writes input sizes sp p n m s := by
  have : (p + k).toNat = p.toNat + k.toNat := by rw [UInt64.toNat_add, Nat.mod_eq_of_lt]; omega
  exact a.imp fun _ _ h => ⟨h.1, h.2.widen (by omega) (by omega)⟩
end

section
variable (r : Ready input sizes sp s) (free : Free input sizes sp p n)
include r free

theorem Ready.put8 (k : UInt64) {v : UInt8} (fits : k.toNat + 1 ≤ n := by decide) :
    Writes input sizes sp p n (rawStoreU8 (p + k) v) s :=
  Writes.widen (r.store8 (free.part r k 1 fits)) (free.within r.laid r.fits).1 fits
theorem Ready.put64 (k : UInt64) {v : UInt64} (fits : k.toNat + 8 ≤ n := by decide) :
    Writes input sizes sp p n (rawStoreU64 (p + k) v) s :=
  Writes.widen (r.store64 (free.part r k 8 fits)) (free.within r.laid r.fits).1 fits
end

theorem pubkeyCopy_safe (r : Ready input sizes sp s) (to : Free input sizes sp p 32)
    (source : Within input sizes sp q 32) : Writes input sizes sp p 32 (pubkeyCopy p q) s := by
  have first := fun v => r.put64 to 0 (v := v)
  simp only [UInt64.add_zero] at first
  unfold pubkeyCopy
  refine .load64 (r.allow (source.start 8)) <| Writes.bind (first _) fun _ r => ?_
  refine .load64 (r.allow (source.part 8 8)) <| Writes.bind (r.put64 to 8) fun _ r => ?_
  refine .load64 (r.allow (source.part 16 8)) <| Writes.bind (r.put64 to 16) fun _ r => ?_
  exact .load64 (r.allow (source.part 24 8)) (r.put64 to 24)

theorem writeKey_safe {k : Key} (r : Ready input sizes sp s) (to : Free input sizes sp p 32) :
    Writes input sizes sp p 32 (writeKey p k) s := by
  unfold writeKey storeU64
  exact Writes.bind (r.put64 to 0) fun _ r => Writes.bind (r.put64 to 8) fun _ r =>
    Writes.bind (r.put64 to 16) fun _ r => r.put64 to 24

end Vault
