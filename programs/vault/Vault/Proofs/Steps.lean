import Vault.State

/-!
# Reasoning about programs

What it means for a step to have succeeded. Proofs take an instruction that went through and work out, one step at a
time, what must have been true for it to get there.
-/

namespace Vault

open LeanSVM

theorem bind_ok {α β : Type} {m : SolanaM α} {f : α → SolanaM β} {s s' : SvmState} {b : β}
    (h : (m >>= f) s = .ok b s') : ∃ a s₁, m s = .ok a s₁ ∧ f a s₁ = .ok b s' := by
  simp only [Bind.bind, SolanaM.bind] at h
  cases hm : m s with
  | ok a s₁ => rw [hm] at h; exact ⟨a, s₁, rfl, h⟩
  | err => rw [hm] at h; cases h

/-- Take the first step off `h`, a run that succeeded, and call it `e`. -/
macro "step" e:ident h:ident : tactic => `(tactic| obtain ⟨_, _, $e:ident, $h:ident⟩ := bind_ok $h)

theorem require_ok {c : Bool} {e : UInt64} {s s' : SvmState} {u : Unit}
    (h : SolanaM.require c e s = .ok u s') : c = true ∧ s = s' := by
  cases c with
  | true => cases h; exact ⟨rfl, rfl⟩
  | false => cases h

/-- Whatever comes after an optional step ran, from the state it left if it was taken. -/
theorem when_ok {β : Type} {c : Prop} [Decidable c] {m : SolanaM Unit} {f : Unit → SolanaM β} {s s' : SvmState} {b : β}
    (h : (if c then m >>= f else f ()) s = .ok b s') : ∃ s₁, f () s₁ = .ok b s' := by
  split at h
  · step e h; exact ⟨_, h⟩
  · exact ⟨_, h⟩

/-! ## Steps that only read -/

/-- If `m` succeeds it returned `a`, for which `P` holds, and changed nothing. -/
structure Reads {α : Type} (m : SolanaM α) (P : SvmState → α → Prop) : Prop where
  ok : ∀ {s s' a}, m s = .ok a s' → s = s' ∧ P s a

theorem Reads.pure {α : Type} {a : α} : Reads (pure a) fun _ b => b = a := ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩

theorem Reads.load8 {p : Ptr} : Reads (rawLoadU8 p) fun s v => v = s.readU8 p := ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩
theorem Reads.load16 {p : Ptr} : Reads (rawLoadU16 p) fun s v => v = s.readU16 p := ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩
theorem Reads.load32 {p : Ptr} : Reads (rawLoadU32 p) fun s v => v = s.readU32 p := ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩
theorem Reads.load64 {p : Ptr} : Reads (rawLoadU64 p) fun s v => v = s.readU64 p := ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩

theorem Reads.require {c : Bool} {e : UInt64} : Reads (SolanaM.require c e) fun _ _ => c = true :=
  ⟨fun h => have ⟨c, same⟩ := require_ok h; ⟨same, c⟩⟩

theorem Reads.bind {α β : Type} {m : SolanaM α} {f : α → SolanaM β} {P : SvmState → α → Prop} {Q : α → SvmState → β → Prop}
    (hm : Reads m P) (hf : ∀ a, Reads (f a) (Q a)) : Reads (m >>= f) fun s b => ∃ a, P s a ∧ Q a s b := by
  refine ⟨fun h => ?_⟩
  obtain ⟨a, _, e, r⟩ := bind_ok h
  obtain ⟨rfl, p⟩ := hm.ok e
  exact ⟨((hf a).ok r).1, a, p, ((hf a).ok r).2⟩

theorem Reads.imp {α : Type} {m : SolanaM α} {P Q : SvmState → α → Prop} (h : Reads m P) (i : ∀ s a, P s a → Q s a) :
    Reads m Q := ⟨fun e => ⟨(h.ok e).1, i _ _ (h.ok e).2⟩⟩

/-! ## Addresses -/

/-- The 32 bytes at `p`. -/
def key (s : SvmState) (p : Ptr) : Key := ⟨s.readU64 p, s.readU64 (p + 8), s.readU64 (p + 16), s.readU64 (p + 24)⟩

/-- Follow a run of loads and comparisons to its answer. -/
local macro "follow" h:ident : tactic => `(tactic|
  repeat' first
    | simp only [Bind.bind, SolanaM.bind, rawLoadU64, Pure.pure, SolanaM.pure] at $h:ident
    | split at $h:ident)

theorem pubkeyEq_reads {p q : Ptr} : Reads (pubkeyEq p q) fun s same => same = true → key s p = key s q := by
  refine ⟨fun {s s' same} h => ?_⟩
  unfold pubkeyEq at h
  follow h; all_goals (cases h; simp_all [key])

theorem pubkeyEq_same {p q : Ptr} {s s' : SvmState} {same : Bool} (h : pubkeyEq p q s = .ok same s')
    (e : key s p = key s q) : same = true := by
  unfold pubkeyEq at h
  follow h; all_goals (cases h; simp_all [key])

theorem keyIs_reads {p : Ptr} {k : Key} : Reads (keyIs p k) fun s same => same = true → key s p = k := by
  refine ⟨fun {s s' same} h => ?_⟩
  unfold keyIs loadU64 at h
  cases k
  follow h; all_goals (cases h; simp_all [key])

/-! ## Writing -/

/-- `acc` does not run past the end of memory. True of every account Solana passes in. -/
def InMemory (acc : AccountView) : Prop := acc.toNat + 512 ≤ 2 ^ 64

/-- Show that two places in memory do not overlap. -/
macro "apart" : tactic => `(tactic| (
  simp only [UInt64.le_iff_toNat_le, UInt64.toNat_add, UInt64.reduceToNat, AccountView.dataPtr, AccountView.ownerPtr, field,
    ABI.accDataOffset, ABI.accOwnerOffset, ABI.accLamportsOffset, ABI.accDataLenOffset,
    Field.tradingKey, Field.expiresAt, Field.lossCap, Field.volumeCap, Field.lossLeft, Field.volumeLeft, Field.refilledAt]
  omega))

theorem key_writeKey {p : Ptr} {k : Key} {s s' : SvmState} {u : Unit} (hp : p.toNat + 32 < 2 ^ 64)
    (h : writeKey p k s = .ok u s') : key s' p = k := by
  unfold writeKey storeU64 at h
  iterate 3 step e h; cases e
  cases h
  simp (disch := apart) only [key, UInt64.add_zero, SvmState.readU64_writeU64_disjoint, SvmState.readU64_writeU64_same]

end Vault
