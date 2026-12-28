import Vault.Proofs.Describe
import Vault.Proofs.MemoryChecks

/-!
# Calling another program, from end to end

Each call stays inside memory, says what the source says it does, and leaves everything it was not given as it was.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p : Ptr} {n : Nat}
  {infos program data : Ptr} {len signers : UInt64} {pass : Passing}

/-- The bytes that describing a call's accounts leaves alone: the scratch space before the descriptions, and all of the
instruction. -/
def Kept (x : UInt64) : Prop := 
  heapStart ≤ x.toNat ∧ x.toNat < heapStart + 0x210 ∨ 0x400000000 ≤ x.toNat

theorem Kept.beside {j : Nat} (b : Buffer infos sp) (few : j < 64) (x : UInt64) (h : Kept x) :
    Beside infos j x := by
  have := infoAt_nat (infos := infos) few b.high; have := metaAt_nat few
  have := b.high
  unfold Kept at h
  constructor <;> unfold Outside <;> omega

theorem header_nat : (Memory.header inputStart).toNat = heapStart + 0x110 := rfl

theorem metas_nat : metasAt.toNat = heapStart + 0x210 := rfl

theorem header_covers {k : Ptr} {m : Nat} (h : Covers Kept k m)
    (clear : k.toNat + m ≤ heapStart + 0x110 ∨ heapStart + 0x138 ≤ k.toNat) :
    Covers (Outside (Memory.header inputStart) 40) k m :=
  outside_covers h.1 (by rw [header_nat]; omega)

theorem header_safe {count : UInt64} (r : Ready input sizes sp s) :
    Safe input (CPI.writeInstruction (Memory.header inputStart) program metasAt count data len) s fun _ s' =>
      Ready input sizes sp s' ∧ Wrote (Memory.header inputStart) 40 s s' ∧ Header s' program count data len := by
  have free : Free input sizes sp (Memory.header inputStart) 40 := free_scratch 0x100 40
  unfold CPI.writeInstruction storeU64
  refine Writes.leaves ?_ fun h => ?_
  · refine Writes.bind (r.put64 free 0) fun _ r => Writes.bind (r.put64 free 8) fun _ r => ?_
    exact Writes.bind (r.put64 free 16) fun _ r => Writes.bind (r.put64 free 24) fun _ r => r.put64 free 32
  iterate 4 step e h; cases e
  cases h
  have at_ : ∀ k : UInt64, k.toNat ≤ 40 → (Memory.header inputStart + k).toNat = heapStart + 0x110 + k.toNat := by
    intro k hk
    rw [add_nat] <;> rw [header_nat]; omega
  have p8 := at_ 8 (by decide); have p16 := at_ 16 (by decide); have p24 := at_ 24 (by decide)
  have p32 := at_ 32 (by decide); have p0 := header_nat
  simp only [UInt64.reduceToNat] at p8 p16 p24 p32
  rw [UInt64.add_zero]
  refine ⟨?_, ?_, ?_, ?_, ?_⟩ <;> generalize Memory.header inputStart = q at * <;> readback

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

/-- From `s` to `s'`, `acc`'s owner, length and data stayed as they were. -/
def Stays (acc : AccountView) (s s' : SvmState) : Prop := ∀ x, Stored s acc x → s'.mem x = s.mem x

/-- Accounts stayed as they were if they belong to a program that no other may write for. -/
def Leaves (input : Input) (s s' : SvmState) : Prop :=
  ∀ {program acc}, input.Guarded program → input.Has acc → key s acc.ownerPtr = program → Stays acc s s'

theorem Stays.same {acc : AccountView} {s' : SvmState} (laid : input.Laid) (has : input.Has acc) (h : Stays acc s s') :
    key s' acc.ownerPtr = key s acc.ownerPtr ∧ size s' acc = size s acc := by
  have b := laid.bounds has
  have owner : acc.ownerPtr.toNat = acc.toNat + 40 := by place
  have length : (acc + 80).toNat = acc.toNat + 80 := by place
  have same : Same (Stored s acc) s { s' with cpiCalls := s.cpiCalls } := ⟨h, rfl⟩
  exact ⟨same.key ⟨by omega, fun x _ _ => .inl (by omega)⟩,
    congrArg UInt64.toNat (same.readU64 ⟨by omega, fun x _ _ => .inr (by omega)⟩)⟩

theorem Stays.trans {acc : AccountView} {s₁ s₂ : SvmState} (laid : input.Laid) (has : input.Has acc)
    (a : Stays acc s s₁) (b : Stays acc s₁ s₂) : Stays acc s s₂ := fun x h => by
  refine (b x ?_).trans (a x h)
  unfold Stored at *; rwa [(a.same laid has).2]

theorem Leaves.trans {s₁ s₂ : SvmState} (laid : input.Laid) (a : Leaves input s s₁) (b : Leaves input s₁ s₂) :
    Leaves input s s₂ := fun guarded has owner => by
  have first := a guarded has owner
  exact first.trans laid has (b guarded has ((first.same laid has).1.trans owner))

theorem stored_handed {acc : AccountView} (laid : input.Laid) (has : input.Has acc) {x : UInt64} (h : Stored s acc x) :
    Handed x := by
  have := laid.bounds has; unfold Stored at h; unfold Handed; omega

theorem Same.leaves {K : UInt64 → Prop} {s' : SvmState} (same : Same K s s') (laid : input.Laid)
    (h : ∀ x, Handed x → K x) : Leaves input s s' :=
  fun _ has _ x stored => same.mem x (h x (stored_handed laid has stored))

/-- What a call to `program` left: only the accounts it was given as writable can have changed, and it said this. -/
structure Called (input : Input) (infos : Ptr) (pass : Passing) (n : Nat) (program : Key) (data : List UInt8)
    (s s' : SvmState) : Prop where
  kept : ∀ x, Spares input infos pass n x → s'.mem x = s.mem x
  leaves : Leaves input s s'
  made : ∃ call, s'.cpiCalls = s.cpiCalls ++ [call] ∧ Asks call program (pass.accounts input n) data

theorem CanWrite.has {acc : AccountView} (d : Described input s infos pass n) (w : CanWrite pass n acc) :
    input.Has acc := by
  obtain ⟨j, hj, rfl, -⟩ := w; exact (d j hj).1

theorem invoke_safe {count : UInt64} (r : Ready input sizes sp s) (b : Buffer infos sp) (few : n ≤ 64)
    (hn : count.toNat = n)
    (d : Described input s infos pass n) (header : Header s program count data len) :
    Safe input (Memory.invoke inputStart infos count signers) s fun _ s' =>
      Ready input (size s') sp s' ∧
      Called input infos pass n (key s program) (memReadBytes s.mem data len.toNat) s s' := by
  obtain rfl : count = .ofNat n := by rw [← hn, UInt64.ofNat_toNat]
  refine ⟨.bind .call fun _ => .require, fun h => ?_⟩
  obtain ⟨kept, left, fits, stack, solana, made⟩ := invoke_frame r b.high few d header h
  have top := b.high
  have small := r.small
  refine ⟨⟨⟨fun i hi => ?_, fits, fun _ => rfl, fun {acc} has x low high => ?_, stack ▸ r.stack, r.room,
    solana.trans r.solana⟩, r.laid, r.small⟩, kept,
    fun guarded has owner x h => left x fun _ => guarded has owner h, made⟩
  · rw [← r.table i hi]
    unfold accountAt Memory.table Memory.scratch
    have at_ : (inputStart - 0xfffffff0 + 0 + UInt64.ofNat i * 4 + 0 : UInt64).toNat = heapStart + 0x10 + i * 4 := by
      rw [show inputStart - 0xfffffff0 = 0x300000010 from rfl]
      simp only [UInt64.toNat_add, UInt64.toNat_mul, UInt64.toNat_ofNat', UInt64.reduceToNat]
      omega
    generalize (inputStart - 0xfffffff0 + 0 + UInt64.ofNat i * 4 + 0 : UInt64) = q at *
    rw [readU32_eq_of_memEqRange (s2 := s) (by omega)]
    rintro x ⟨l, h⟩
    simp only [UInt64.reduceToNat] at h
    refine kept x ⟨?_, ?_, ?_, fun acc w => ?_⟩
    · unfold Outside; omega
    · unfold Outside; rw [header_nat]; omega
    · unfold Outside; rw [metas_nat]; omega
    · have := r.laid.bounds (w.has d); omega
  · have b := r.laid.bounds has
    rw [kept x ⟨?_, ?_, ?_, fun other w => ?_⟩]
    · exact r.heads has x low high
    · unfold Outside; omega
    · unfold Outside; rw [header_nat]; omega
    · unfold Outside; rw [metas_nat]; omega
    · by_cases e : other = acc
      · subst e; omega
      · have := r.laid.apart (w.has d) has e; omega

/-- Describing the call itself comes after describing its accounts, and leaves them be. -/
theorem Described.header {s' : SvmState} (d : Described input s infos pass n) (b : Buffer infos sp) (few : n ≤ 64)
    (r : Ready input sizes sp s) (r' : Ready input sizes sp s') (w : Wrote (Memory.header inputStart) 40 s s') :
    Described input s' infos pass n := d.same r r' w.toSame fun j hj => by
  have high := b.high
  have := infoAt_nat (infos := infos) (j := j) (by omega) high; have := metaAt_nat (j := j) (by omega)
  exact ⟨outside_covers (by omega) (by rw [header_nat]; omega), outside_covers (by omega) (by rw [header_nat]; omega)⟩

theorem header_handed (x : UInt64) (h : Handed x) : Outside (Memory.header inputStart) 40 x := by
  unfold Handed at h; unfold Outside; rw [header_nat]; omega

/-- `Memory.call` with its accounts described. -/
theorem call_safe {count : UInt64} (r : Ready input sizes sp s) (b : Buffer infos sp) (few : n ≤ 64)
    (hn : count.toNat = n)
    (d : Described input s infos pass n) (p : Covers (Outside (Memory.header inputStart) 40) program 32)
    (q : Covers (Outside (Memory.header inputStart) 40) data len.toNat) :
    Safe input (Memory.call inputStart infos program count data len) s fun _ s' =>
      Ready input (size s') sp s' ∧
      Called input infos pass n (key s program) (memReadBytes s.mem data len.toNat) s s' := by
  refine (header_safe r).bind fun _ s₁ ⟨r₁, w, header⟩ => ?_
  refine (invoke_safe r₁ b few hn (d.header b few r r₁ w) header).imp fun _ s' ⟨r', c⟩ => ⟨r', fun x h => ?_, ?_, ?_⟩
  · exact (c.kept x h).trans (w.mem x h.2.1)
  · exact Leaves.trans r.laid (w.toSame.leaves r.laid header_handed) c.leaves
  · have made := c.made
    rwa [w.toSame.key p, bytes_same w.mem q, w.calls] at made

/-- A call seen from an earlier moment, if nothing since then touched what it says or anything it spares. -/
theorem Called.since {K : UInt64 → Prop} {s₁ s' : SvmState}
    (c : Called input infos pass n (key s₁ program) (memReadBytes s₁.mem data len.toNat) s₁ s') (same : Same K s s₁)
    (laid : input.Laid) (handed : ∀ x, Handed x → K x) (h : ∀ x, Spares input infos pass n x → K x)
    (p : Covers K program 32) (q : Covers K data len.toNat) :
    Called input infos pass n (key s program) (memReadBytes s.mem data len.toNat) s s' := by
  refine ⟨fun x hx => (c.kept x hx).trans (same.mem x (h x hx)), 
    Leaves.trans laid (same.leaves laid handed) c.leaves, ?_⟩
  have made := c.made
  rwa [same.key p, bytes_same same.mem q, same.calls] at made

theorem spares_beside {j : Nat} (b : Buffer infos sp) (few : j < 64) (x : UInt64) (h : Spares input infos pass n x) :
    Beside infos j x := by
  have := infoAt_nat (infos := infos) few b.high; have := metaAt_nat few
  obtain ⟨a, -, m, -⟩ := h
  unfold Outside at a m
  rw [metas_nat] at m
  constructor <;> unfold Outside <;> omega

theorem handed_beside {j : Nat} (b : Buffer infos sp) (few : j < 64) (x : UInt64) (h : Handed x) : Beside infos j x :=
  Kept.beside b few x (.inr h)

theorem Covers.sub {K L : UInt64 → Prop} (h : Covers K p n) (i : ∀ x, K x → L x) : Covers L p n :=
  ⟨h.1, fun x a b => i x (h.2 x a b)⟩

/-- The header is out of the way of the descriptions. -/
theorem header_kept : Covers Kept (Memory.header inputStart) 40 :=
  ⟨by rw [header_nat]; omega, fun x a b => by rw [header_nat] at a b; unfold Kept; omega⟩

/-! ## The exchange -/

/-- What the exchange gets of the instruction's account `i`: the trading key's signature, and otherwise only whether the
transaction lets the account be written to. -/
def routed (input : Input) (i : Nat) : Passed :=
  let acc := input.account i
  let isTrader := acc == input.account 0
  ⟨acc, if isTrader then 0 else input.start.readU8 (acc + 2), if isTrader then 1 else 0⟩

/-- The accounts of the exchange's call. -/
def route (input : Input) : Passing := fun j => routed input (j + 8)

theorem route_at {i : Nat} (h : 8 ≤ i) : route input (i - 8) = routed input i := by
  unfold route; rw [Nat.sub_add_cancel h]

theorem exchange_safe {i count : UInt64} (r : Ready input sizes sp s) (b : Buffer infos sp)
    (all : count.toNat = input.count)
    (low : 8 ≤ i.toNat) (high : i.toNat ≤ count.toNat) (header : Header s program (count - swapAccounts) data len)
    (d : Described input s infos (route input) (i.toNat - 8)) (p : Covers Kept program 32)
    (q : Covers Kept data len.toNat) (seen : ∀ k, 8 ≤ k → k < i.toNat → input.account k ≠ input.account 1) :
    Safe input (Memory.exchange inputStart infos i count) s fun _ s' =>
      Ready input (size s') sp s' ∧
      Called input infos (route input) (input.count - 8) (key s program) (memReadBytes s.mem data len.toNat)
        s s' ∧ ∀ k, 8 ≤ k → k < input.count → input.account k ≠ input.account 1 := by
  have small := r.small
  have less : ∀ {i : UInt64}, 8 ≤ i.toNat → (i - swapAccounts).toNat = i.toNat - 8 := fun h =>
    UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr h)
  induction i using Memory.exchange.induct (count := count) generalizing s with
  | case1 i more ih =>
    rw [Memory.exchange, dite_eq_left more]
    have more := UInt64.lt_iff_toNat_lt.mp more
    refine r.account i i.toNat (by omega) fun has => r.account 1 1 (by omega) fun _ => .check fun other => ?_
    have other : input.account i.toNat ≠ input.account 1 := by simpa using other
    have step : (i + 1).toNat = i.toNat + 1 := add_nat (by change _ + 1 < _; omega)
    refine .load8 (r.allow (has.header r.laid _ 1)) (r.account 0 0 (by omega) fun _ => ?_)
    rw [show s.readU8 _ = _ from r.flag has 2]
    have few : i.toNat - 8 < 64 := by omega
    refine (pass_safe r b few (less low) has).bind fun _ s₁ ⟨r₁, slot, same⟩ => ?_
    have at_ := route_at (input := input) low
    have d₁ := d.next r b.high few (by rw [at_]; exact has) ⟨r₁, by rw [at_]; exact slot, same⟩
    have kept := fun x => Kept.beside b few x
    refine (ih r₁ (by omega) (by omega) (header.same same (header_kept.sub kept))
      (by rw [step, show i.toNat + 1 - 8 = i.toNat - 8 + 1 by omega]; exact d₁) (fun k l h => ?_)).imp
      fun _ s' ⟨r', c, never⟩ => ⟨r', c.since same r.laid (handed_beside b few)
        (fun x h => spares_beside b few x h) (p.sub kept) (q.sub kept), never⟩
    rcases Nat.lt_or_ge k i.toNat with l' | l'
    · exact seen k l l'
    · obtain rfl : k = i.toNat := by omega
      exact other
  | case2 i done =>
    rw [Memory.exchange, dite_eq_right done]
    have done := Nat.not_lt.mp fun h => done (UInt64.lt_iff_toNat_lt.mpr h)
    obtain rfl : i = count := UInt64.toNat_inj.mp (by omega)
    have masked : ((i - swapAccounts) &&& 63) = i - swapAccounts := by
      apply UInt64.toNat_inj.mp
      rw [UInt64.toNat_and, less low]
      exact Nat.and_two_pow_sub_one_of_lt_two_pow (n := 6) (by omega)
    rw [masked]
    rw [all] at d seen
    exact (invoke_safe r b (by omega) (by rw [less low, all]) d header).imp fun _ s' ⟨r', c⟩ => ⟨r', c, seen⟩

/-! ## A transfer -/

/-- The accounts of a withdrawal's transfer: the source, the mint, the destination, the vault, which signs, then any the
token's issuer asks for, unsigned. -/
def sent (input : Input) : Passing
  | 0 => ⟨input.account 3, 1, 0⟩
  | 1 => ⟨input.account 4, 0, 0⟩
  | 2 => ⟨input.account 5, 1, 0⟩
  | 3 => ⟨input.account 1, 0, 1⟩
  | j + 4 => ⟨input.account (j + 7), input.start.readU8 (input.account (j + 7) + 2), 0⟩

theorem sent_at {i : Nat} (h : 7 ≤ i) :
    sent input (i - 3) = ⟨input.account i, input.start.readU8 (input.account i + 2), 0⟩ := by
  obtain ⟨j, rfl⟩ : ∃ j, i = j + 7 := ⟨i - 7, by omega⟩
  rfl

theorem transfer_safe {i count : UInt64} (r : Ready input sizes sp s) (b : Buffer infos sp)
    (all : count.toNat = input.count)
    (low : 7 ≤ i.toNat) (high : i.toNat ≤ count.toNat) (header : Header s program (count - 3) data len)
    (d : Described input s infos (sent input) (i.toNat - 3)) (p : Covers Kept program 32)
        (q : Covers Kept data len.toNat) :
    Safe input (Memory.transfer inputStart infos i count) s fun _ s' =>
      Ready input (size s') sp s' ∧
      Called input infos (sent input) (input.count - 3) (key s program) (memReadBytes s.mem data len.toNat) s s' := by
  have small := r.small
  have less : ∀ {i : UInt64}, 7 ≤ i.toNat → (i - 3).toNat = i.toNat - 3 := fun h =>
    UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (Nat.le_trans (by decide) h))
  induction i using Memory.transfer.induct (count := count) generalizing s with
  | case1 i more ih =>
    rw [Memory.transfer, dite_eq_left more]
    have more := UInt64.lt_iff_toNat_lt.mp more
    have step : (i + 1).toNat = i.toNat + 1 := add_nat (by change _ + 1 < _; omega)
    have few : i.toNat - 3 < 64 := by omega
    have at_ := sent_at (input := input) low
    have kept := fun x => Kept.beside b few x
    refine r.account i i.toNat (by omega) fun has => .load8 (r.allow (has.header r.laid _ 1)) ?_
    rw [show s.readU8 _ = _ from r.flag has 2]
    refine (pass_safe r b few (less low) has).bind fun _ s₁ ⟨r₁, slot, same⟩ => ?_
    have d₁ := d.next r b.high few (by rw [at_]; exact has) ⟨r₁, by rw [at_]; exact slot, same⟩
    exact (ih r₁ (by omega) (by omega) (header.same same (header_kept.sub kept))
      (by rw [step, show i.toNat + 1 - 3 = i.toNat - 3 + 1 by omega]; exact d₁)).imp fun _ s' ⟨r', c⟩ =>
        ⟨r', c.since same r.laid (handed_beside b few) (fun x h => spares_beside b few x h) (p.sub kept)
          (q.sub kept)⟩
  | case2 i done =>
    rw [Memory.transfer, dite_eq_right done]
    have done := Nat.not_lt.mp fun h => done (UInt64.lt_iff_toNat_lt.mpr h)
    obtain rfl : i = count := UInt64.toNat_inj.mp (by omega)
    have masked : ((i - 3) &&& 63) = i - 3 := by
      apply UInt64.toNat_inj.mp
      rw [UInt64.toNat_and, less low]
      exact Nat.and_two_pow_sub_one_of_lt_two_pow (n := 6) (by omega)
    rw [masked]
    rw [all] at d
    exact invoke_safe r b (by omega) (by rw [less low, all]) d header

end Vault
