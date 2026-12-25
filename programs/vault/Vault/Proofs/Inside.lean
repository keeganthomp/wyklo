import Vault.Proofs.Input

/-!
# Staying inside memory

`Inside input m s` says that every load and store `m` makes when run from `s` is somewhere the program may touch. It is
built one step at a time and has no other way to be true: each load and store in the source needs its own proof.

Calls into Solana itself, such as `sha256` or calling another program, are not loads or stores of ours. Solana checks
their addresses itself, and ends the transaction if one is wrong.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

/-- The places in memory the program may touch, from the first byte up to the second, when each account's data is
`sizes` long and the stack goes down to `sp`. An account's data counts only as far as its length, not the room Solana
leaves after it. -/
inductive Region (input : Input) (sizes : AccountView → Nat) (sp : Nat) : Nat → Nat → Prop
  | heap : Region input sizes sp heapStart (heapStart + 0x8000)
  | stack : Region input sizes sp sp stackTop
  | count : Region input sizes sp inputStart.toNat (inputStart.toNat + 8)
  | entry {i} : i < input.count → Region input sizes sp (input.slot i).toNat ((input.slot i).toNat + 8)
  | header {acc} : input.Has acc → Region input sizes sp acc.toNat (acc.toNat + 88)
  | data {acc} : input.Has acc → Region input sizes sp (acc.toNat + 88) (acc.toNat + 88 + sizes acc)
  | instruction : Region input sizes sp (input.slot input.count).toNat input.finish

/-- The `n` bytes at `p` are all in one of those places. -/
def Within (input : Input) (sizes : AccountView → Nat) (sp : Nat) (p : Ptr) (n : Nat) : Prop :=
  p.toNat + n < 2 ^ 64 ∧ ∃ start stop, Region input sizes sp start stop ∧ start ≤ p.toNat ∧ p.toNat + n ≤ stop

/-- The same, going by how long the accounts and the stack are in `s`. -/
abbrev Allowed (input : Input) (s : SvmState) : Ptr → Nat → Prop := Within input (size s) s.stackSp.toNat

inductive Inside (input : Input) : {α : Type} → SolanaM α → SvmState → Prop
  | pure {α s} {a : α} : Inside input (pure a) s
  | fail {α s e} : Inside input (SolanaM.fail e : SolanaM α) s
  | load8 {s p} : Allowed input s p 1 → Inside input (rawLoadU8 p) s
  | load16 {s p} : Allowed input s p 2 → Inside input (rawLoadU16 p) s
  | load32 {s p} : Allowed input s p 4 → Inside input (rawLoadU32 p) s
  | load64 {s p} : Allowed input s p 8 → Inside input (rawLoadU64 p) s
  | store8 {s p v} : Allowed input s p 1 → Inside input (rawStoreU8 p v) s
  | store32 {s p v} : Allowed input s p 4 → Inside input (rawStoreU32 p v) s
  | store64 {s p v} : Allowed input s p 8 → Inside input (rawStoreU64 p v) s
  | stack {s n} : stackTop - 0x1000 + (n.toNat + 7) / 8 * 8 ≤ s.stackSp.toNat → Inside input (rawStackAlloc n) s
  | clock {s p} : Inside input (sysGetClock p) s
  | sha256 {s a b c} : Inside input (sysSha256 a b c) s
  | findAddress {s a b c d e} : Inside input (sysTryFindProgramAddress a b c d e) s
  | call {s a b c d e} : Inside input (sysInvokeSignedC a b c d e) s
  | bind {α β s} {m : SolanaM α} {f : α → SolanaM β} : Inside input m s →
      (∀ {a s'}, m s = .ok a s' → Inside input (f a) s') → Inside input (m >>= f) s

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p : Ptr} {n : Nat}

theorem Inside.require {c : Bool} {e : UInt64} {s : SvmState} : Inside input (SolanaM.require c e) s := by
  cases c
  · exact .fail
  · exact .pure

/-! ## What stays true while the program runs -/

/-- The accounts are the ones they were, `sizes` long, with the same permissions, and the program's own table still says
so. `sp` is how far down the stack goes. -/
structure Fine (input : Input) (sizes : AccountView → Nat) (sp : Nat) (s : SvmState) : Prop where
  table : ∀ i < input.count, accountAt inputStart s (.ofNat i) = input.account i
  fits : ∀ {acc}, input.Has acc → sizes acc ≤ input.room acc
  sizes : ∀ {acc}, input.Has acc → size s acc = sizes acc
  heads : ∀ {acc}, input.Has acc → ∀ x : UInt64, acc.toNat ≤ x.toNat → x.toNat < acc.toNat + 40 →
      s.mem x = input.start.mem x
  stack : s.stackSp.toNat = sp
  room : sp ≤ stackTop
  solana : s.cpiHandler = input.start.cpiHandler

/-- Places the program can write to without disturbing that: its scratch space after the table, the stack, an account's
data, and its owner and SOL. -/
inductive Free (input : Input) (sizes : AccountView → Nat) (sp : Nat) (p : Ptr) (n : Nat) : Prop
  | heap : heapStart + 0x110 ≤ p.toNat → p.toNat + n ≤ heapStart + 0x8000 → Free input sizes sp p n
  | stack : sp ≤ p.toNat → p.toNat + n ≤ stackTop → Free input sizes sp p n
  | data {acc} : input.Has acc → acc.toNat + 88 ≤ p.toNat → p.toNat + n ≤ acc.toNat + 88 + sizes acc →
      Free input sizes sp p n
  | header {acc} : input.Has acc → acc.toNat + 40 ≤ p.toNat → p.toNat + n ≤ acc.toNat + 80 → Free input sizes sp p n

theorem Fine.allow (fine : Fine input sizes sp s) (h : Within input sizes sp p n) : Allowed input s p n := by
  obtain ⟨wrap, start, stop, region, low, high⟩ := h
  refine ⟨wrap, start, stop, ?_, low, high⟩
  rw [fine.stack]
  cases region with
  | heap => exact .heap
  | stack => exact .stack
  | count => exact .count
  | entry i => exact .entry i
  | header has => exact .header has
  | data has => rw [← fine.sizes has]; exact .data has
  | instruction => exact .instruction

theorem Free.within (free : Free input sizes sp p n) (laid : input.Laid)
    (fits : ∀ {acc}, input.Has acc → sizes acc ≤ input.room acc) :
    Within input sizes sp p n := by
  cases free with
  | heap => exact ⟨by omega, _, _, .heap, by omega, by omega⟩
  | stack => exact ⟨by omega, _, _, .stack, by omega, by omega⟩
  | data has => have := laid.bounds has; have := fits has; exact ⟨by omega, _, _, .data has, by omega, by omega⟩
  | header has => have := laid.bounds has; exact ⟨by omega, _, _, .header has, by omega, by omega⟩

/-- From `s` to `s'` no byte that `K` holds for changed, and no call was made. -/
structure Same (K : UInt64 → Prop) (s s' : SvmState) : Prop where
  mem : ∀ x, K x → s'.mem x = s.mem x
  calls : s'.cpiCalls = s.cpiCalls

section
variable {K : UInt64 → Prop} {s s' : SvmState} {q : Ptr}

theorem Same.refl : Same K s s := ⟨fun _ _ => rfl, rfl⟩

theorem Same.trans {s₁ s₂ s₃ : SvmState} (a : Same K s₁ s₂) (b : Same K s₂ s₃) : Same K s₁ s₃ :=
  ⟨fun x h => (b.mem x h).trans (a.mem x h), b.calls.trans a.calls⟩

theorem Same.sub {L : UInt64 → Prop} (a : Same K s s') (h : ∀ x, L x → K x) : Same L s s' :=
  ⟨fun x l => a.mem x (h x l), a.calls⟩

/-- `K` holds for all the `n` bytes at `p`. -/
def Covers (K : UInt64 → Prop) (p : Ptr) (n : Nat) : Prop :=
  p.toNat + n ≤ 2 ^ 64 ∧ ∀ x : UInt64, p.toNat ≤ x.toNat → x.toNat < p.toNat + n → K x

theorem Covers.part {p : Ptr} {n : Nat} (h : Covers K p n) (k : UInt64) (m : Nat) (some_ : 0 < m := by decide)
    (fits : k.toNat + m ≤ n := by decide) : Covers K (p + k) m := by
  have wrap := h.1
  have : (p + k).toNat = p.toNat + k.toNat := by rw [UInt64.toNat_add, Nat.mod_eq_of_lt]; omega
  exact ⟨by omega, fun x _ _ => h.2 x (by omega) (by omega)⟩

theorem Same.range {n : UInt64} (a : Same K s s') (h : Covers K q n.toNat) : memEqRange s'.mem s.mem q n :=
  fun x ⟨low, high⟩ => a.mem x (h.2 x low high)

theorem Same.readU8 (a : Same K s s') (h : Covers K q 1) : s'.readU8 q = s.readU8 q :=
  a.mem q (h.2 q (Nat.le_refl _) (Nat.lt_succ_self _))
theorem Same.readU16 (a : Same K s s') (h : Covers K q 2) : s'.readU16 q = s.readU16 q := by
  unfold SvmState.readU16
  have wrap := h.1
  have at_ : (q + 1).toNat = q.toNat + 1 := by rw [UInt64.toNat_add]; simp only [UInt64.reduceToNat]; omega
  rw [a.mem q (h.2 q (Nat.le_refl _) (by omega)), a.mem (q + 1) (h.2 _ (by omega) (by omega))]
theorem Same.readU32 (a : Same K s s') (h : Covers K q 4) : s'.readU32 q = s.readU32 q :=
  readU32_eq_of_memEqRange h.1 (a.range h)
theorem Same.readU64 (a : Same K s s') (h : Covers K q 8) : s'.readU64 q = s.readU64 q :=
  readU64_eq_of_memEqRange h.1 (a.range h)

theorem Same.key (a : Same K s s') (h : Covers K q 32) : key s' q = key s q := by
  have first := h.part 0 8
  rw [UInt64.add_zero] at first
  unfold Vault.key
  rw [a.readU64 first, a.readU64 (h.part 8 8), a.readU64 (h.part 16 8), a.readU64 (h.part 24 8)]

theorem bytes_same {m m' : UInt64 → UInt8} (same : ∀ x, K x → m' x = m x) : ∀ {n : Nat} {p : Ptr}, Covers K p n →
    memReadBytes m' p n = memReadBytes m p n
  | 0, _, _ => rfl
  | n + 1, p, h => by
    have rest : memReadBytes m' (p + 1) n = memReadBytes m (p + 1) n := by
      cases n with
      | zero => rfl
      | succ n => exact bytes_same same (h.part 1 (n + 1) (by omega) (by simp only [UInt64.reduceToNat]; omega))
    rw [memReadBytes, memReadBytes, rest, same p (h.2 p (Nat.le_refl _) (by omega))]
end

/-- The bytes other than the `n` at `p`. -/
def Outside (p : Ptr) (n : Nat) (x : UInt64) : Prop := x.toNat < p.toNat ∨ p.toNat + n ≤ x.toNat

theorem outside_covers {q : Ptr} {m : Nat} (wrap : q.toNat + m ≤ 2 ^ 64)
    (h : q.toNat + m ≤ p.toNat ∨ p.toNat + n ≤ q.toNat) : Covers (Outside p n) q m :=
  ⟨wrap, fun x _ _ => by unfold Outside; omega⟩

/-- Only the `n` bytes at `p` differ. -/
structure Wrote (p : Ptr) (n : Nat) (s s' : SvmState) : Prop extends Same (Outside p n) s s' where
  stack : s'.stackSp = s.stackSp
  solana : s'.cpiHandler = s.cpiHandler

theorem Wrote.trans {s₁ s₂ s₃ : SvmState} (a : Wrote p n s₁ s₂) (b : Wrote p n s₂ s₃) : Wrote p n s₁ s₃ :=
  ⟨a.toSame.trans b.toSame, b.stack.trans a.stack, b.solana.trans a.solana⟩

theorem Wrote.widen {s s' : SvmState} {q : Ptr} {m : Nat} (a : Wrote q m s s') (low : p.toNat ≤ q.toNat)
    (high : q.toNat + m ≤ p.toNat + n) : Wrote p n s s' :=
  ⟨a.toSame.sub fun x h => by unfold Outside at *; omega, a.stack, a.solana⟩

theorem Wrote.readU8 {s s' : SvmState} {q : Ptr} (a : Wrote p n s s')
    (h : q.toNat + 1 ≤ p.toNat ∨ p.toNat + n ≤ q.toNat) : s'.readU8 q = s.readU8 q :=
  a.toSame.readU8 (outside_covers (by have := q.toNat_lt; omega) h)
theorem Wrote.readU32 {s s' : SvmState} {q : Ptr} (a : Wrote p n s s') (wrap : q.toNat + 4 ≤ 2 ^ 64)
    (h : q.toNat + 4 ≤ p.toNat ∨ p.toNat + n ≤ q.toNat) : s'.readU32 q = s.readU32 q :=
  a.toSame.readU32 (outside_covers wrap h)
theorem Wrote.readU64 {s s' : SvmState} {q : Ptr} (a : Wrote p n s s') (wrap : q.toNat + 8 ≤ 2 ^ 64)
    (h : q.toNat + 8 ≤ p.toNat ∨ p.toNat + n ≤ q.toNat) : s'.readU64 q = s.readU64 q :=
  a.toSame.readU64 (outside_covers wrap h)
theorem Wrote.store8 {v : UInt8} : Wrote p 1 s (s.writeU8 p v) :=
  ⟨⟨fun x h => mem_writeU8_outside s p x v (by
    unfold Outside at h; unfold inSpan; simp only [UInt64.reduceToNat]; omega), rfl⟩, rfl, rfl⟩
theorem Wrote.store32 {v : UInt32} (wrap : p.toNat + 4 ≤ 2 ^ 64) : Wrote p 4 s (s.writeU32 p v) :=
  ⟨⟨fun x h => mem_writeU32_outside s p x v wrap (by
    unfold Outside at h; unfold inSpan; simp only [UInt64.reduceToNat]; omega), rfl⟩, rfl, rfl⟩
theorem Wrote.store64 {v : UInt64} (wrap : p.toNat + 8 ≤ 2 ^ 64) : Wrote p 8 s (s.writeU64 p v) :=
  ⟨⟨fun x h => mem_writeU64_outside_span s p x v wrap (by
    unfold Outside at h; unfold inSpan; simp only [UInt64.reduceToNat]; omega), rfl⟩, rfl, rfl⟩

/-- Writing in one of the free places leaves the rest as it was. -/
theorem Fine.wrote {s' : SvmState} (fine : Fine input sizes sp s) (laid : input.Laid) (small : input.count ≤ 64)
    (free : Free input sizes sp p n) (w : Wrote p n s s') : Fine input sizes sp s' := by
  have room := fine.room
  refine ⟨fun i hi => ?_, fine.fits, fun {acc} has => ?_, fun {acc} has => ?_, by rw [w.stack]; exact fine.stack, room,
    w.solana.trans fine.solana⟩
  · rw [← fine.table i hi]
    unfold accountAt Memory.table Memory.scratch
    have at_ : (inputStart - 0xfffffff0 + 0 + UInt64.ofNat i * 4 + 0 : UInt64).toNat = heapStart + 0x10 + i * 4 := by
      rw [show inputStart - 0xfffffff0 = 0x300000010 from rfl]
      simp only [UInt64.toNat_add, UInt64.toNat_mul, UInt64.toNat_ofNat', UInt64.reduceToNat]
      omega
    rw [w.readU32 (by rw [at_]; omega)]
    rw [at_]
    cases free with
    | heap | stack => omega
    | data has => have := laid.bounds has; have := fine.fits has; omega
    | header has => have := laid.bounds has; omega
  · rw [← fine.sizes has]
    unfold size
    have b := laid.bounds has
    have at_ : (acc + 80).toNat = acc.toNat + 80 := by
      rw [UInt64.toNat_add]; simp only [UInt64.reduceToNat]; omega
    rw [w.readU64 (by rw [at_]; omega)]
    rw [at_]
    cases free with
    | heap | stack => omega
    | @data other has' =>
      have := fine.fits has'
      by_cases e : other = acc
      · subst e; omega
      · rcases laid.apart has' has e with h | h <;> omega
    | @header other has' =>
      by_cases e : other = acc
      · subst e; omega
      · rcases laid.apart has' has e with h | h <;> omega
  · intro x low high
    rw [← fine.heads has x low high]
    have b := laid.bounds has
    refine w.mem x ?_
    unfold Outside
    cases free with
    | heap | stack => omega
    | @data other has' =>
      have := fine.fits has'
      by_cases e : other = acc
      · subst e; omega
      · rcases laid.apart has' has e with h | h <;> omega
    | @header other has' =>
      by_cases e : other = acc
      · subst e; omega
      · rcases laid.apart has' has e with h | h <;> omega

/-- The first 40 bytes of an account are as they were at the start: whether it signed, whether it can be written to, and
its address. -/
theorem Fine.head (fine : Fine input sizes sp s) (laid : input.Laid) {acc : AccountView} (has : input.Has acc) :
    Same (fun x => acc.toNat ≤ x.toNat ∧ x.toNat < acc.toNat + 40) { input.start with cpiCalls := s.cpiCalls } s ∧
    acc.toNat + 40 ≤ 2 ^ 64 :=
  ⟨⟨fun x h => fine.heads has x h.1 h.2, rfl⟩, by have := laid.bounds has; omega⟩

end Vault
