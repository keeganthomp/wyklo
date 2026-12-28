import Vault.Proofs.Memory
import Vault.Proofs.Bytes
import Vault.Proofs.Calls

/-!
# What a call to another program can change

Only the accounts it was given as writable. This is about any program at all, so it covers an exchange that lies.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p : Ptr} {n : Nat}

abbrev metasAt : Ptr := Memory.metas inputStart
/-- Where the description of a call's account `j` is, and its permissions. -/
def infoAt (infos : Ptr) (j : Nat) : Ptr := infos + .ofNat (j * 56)
def metaAt (j : Nat) : Ptr := metasAt + .ofNat (j * 16)

/-- Account `j` of the next call is `acc`, with these permissions. -/
structure Slot (s : SvmState) (infos : Ptr) (j : Nat) (acc : AccountView) (writable signer : UInt8) : Prop where
  key : s.readU64 (infoAt infos j) = acc.keyPtr
  lamports : s.readU64 (infoAt infos j + 8) = acc + 72
  length : s.readU64 (infoAt infos j + 16) = s.readU64 (acc + 80)
  data : s.readU64 (infoAt infos j + 24) = acc + 88
  owner : s.readU64 (infoAt infos j + 32) = acc + 40
  metaKey : s.readU64 (metaAt j) = acc.keyPtr
  writable : s.readU8 (metaAt j + 8) = writable
  signer : s.readU8 (metaAt j + 9) = signer

theorem metaAt_nat {j : Nat} (h : j < 64) : (metaAt j).toNat = heapStart + 0x210 + j * 16 := by
  unfold metaAt metasAt Memory.metas Memory.scratch
  rw [show inputStart - 0xfffffff0 = 0x300000010 from rfl]
  simp only [UInt64.toNat_add, UInt64.toNat_ofNat', UInt64.reduceToNat]
  omega

theorem infoAt_nat {infos : Ptr} {j : Nat} (h : j < 64) (room : infos.toNat + 3584 ≤ stackTop) :
    (infoAt infos j).toNat = infos.toNat + j * 56 := by
  unfold infoAt
  simp only [UInt64.toNat_add, UInt64.toNat_ofNat']
  omega

theorem add_nat {a k : UInt64} (h : a.toNat + k.toNat < 2 ^ 64) : (a + k).toNat = a.toNat + k.toNat := by
  rw [UInt64.toNat_add, Nat.mod_eq_of_lt h]

/-- Where the description of account `j` is. -/
def Holds (K : UInt64 → Prop) (infos : Ptr) (j : Nat) : Prop := Covers K (infoAt infos j) 56 ∧ Covers K (metaAt j) 16

/-- Changes elsewhere leave the description as it was. -/
theorem Slot.same {K : UInt64 → Prop} {s' : SvmState} {infos : Ptr} {j : Nat} {acc : AccountView} {w g : UInt8}
    (slot : Slot s infos j acc w g) (same : Same K s s') (h : Holds K infos j)
    (length : s'.readU64 (acc + 80) = s.readU64 (acc + 80)) : Slot s' infos j acc w g := by
  obtain ⟨i, m⟩ := h
  have first := i.part 0 8
  have mfirst := m.part 0 8
  rw [UInt64.add_zero] at first mfirst
  exact ⟨(same.readU64 first).trans slot.key, (same.readU64 (i.part 8 8)).trans slot.lamports,
    by rw [same.readU64 (i.part 16 8), length]; exact slot.length, (same.readU64 (i.part 24 8)).trans slot.data,
    (same.readU64 (i.part 32 8)).trans slot.owner, (same.readU64 mfirst).trans slot.metaKey,
    (same.readU8 (m.part 8 1)).trans slot.writable, (same.readU8 (m.part 9 1)).trans slot.signer⟩

/-! ## Reading the descriptions back, as Solana does -/

theorem decodeInfos_mem {mem : UInt64 → UInt8} {info : CpiAccountInfo} : ∀ {k : Nat} {infos : Ptr},
    info ∈ decodeCpiInfos mem infos k → ∃ j < k, info ∈ decodeCpiInfos mem (infoAt infos j) 1
  | 0, _, h => by cases h
  | k + 1, infos, h => by
    rcases List.mem_cons.mp h with rfl | h
    · refine ⟨0, by omega, ?_⟩
      rw [show infoAt infos 0 = infos by unfold infoAt; simp]
      exact List.mem_cons_self
    · obtain ⟨j, hj, h⟩ := decodeInfos_mem h
      refine ⟨j + 1, by omega, ?_⟩
      rwa [show infoAt infos (j + 1) = infoAt (infos + 56) j by
        unfold infoAt; rw [UInt64.add_assoc]; congr 1
        rw [Nat.add_mul, Nat.add_comm, UInt64.ofNat_add]; rfl]

theorem decodeMetas_eq {mem : UInt64 → UInt8} : ∀ {k : Nat} {metas : Ptr},
    decodeCpiMetas mem metas k = (List.range k).map fun j =>
      let at_ := metas + .ofNat (j * 16)
      { pubkeyPtr := memReadU64 mem at_, isWritable := mem (at_ + 8) != 0, isSigner := mem (at_ + 9) != 0 }
  | 0, _ => rfl
  | k + 1, metas => by
    rw [List.range_succ_eq_map, List.map_cons, List.map_map, decodeCpiMetas, decodeMetas_eq]
    congr 1
    · simp
    · apply List.map_congr_left
      intro j _
      have : metas + 16 + .ofNat (j * 16) = metas + .ofNat ((j + 1) * 16) := by
        rw [UInt64.add_assoc]; congr 1
        rw [Nat.add_mul, Nat.add_comm, UInt64.ofNat_add]; rfl
      simp only [Function.comp, this]

theorem within_sub {a p : UInt64} {n : Nat} (h : (a - p).toNat < n) (wrap : p.toNat + n ≤ 2 ^ 64) :
    p.toNat ≤ a.toNat ∧ a.toNat < p.toNat + n := by
  have := a.toNat_lt; have := p.toNat_lt
  rw [UInt64.toNat_sub] at h
  omega

theorem mem_key {a b : Ptr} (h : memEq32 s.mem a b = true) : key s a = key s b := by
  unfold memEq32 at h
  simp only [Bool.and_eq_true, beq_iff_eq] at h
  obtain ⟨⟨⟨h₀, h₁⟩, h₂⟩, h₃⟩ := h
  have words : ∀ p, key s p =
      ⟨memReadU64 s.mem p, memReadU64 s.mem (p + 8), memReadU64 s.mem (p + 16), memReadU64 s.mem (p + 24)⟩ := fun _ =>
          rfl
  rw [words, words, h₀, h₁, h₂, h₃]

/-! ## The call -/

/-- A call to `program`, with `n` accounts and `len` bytes at `data`, is described at `header`. -/
structure Header (s : SvmState) (program : Ptr) (n data len : UInt64) : Prop where
  program : s.readU64 (Memory.header inputStart) = program
  metas : s.readU64 (Memory.header inputStart + 8) = metasAt
  count : s.readU64 (Memory.header inputStart + 16) = n
  data : s.readU64 (Memory.header inputStart + 24) = data
  length : s.readU64 (Memory.header inputStart + 32) = len

theorem Header.same {K : UInt64 → Prop} {s' : SvmState} {program : Ptr} {k data len : UInt64}
    (header : Header s program k data len) (same : Same K s s') (h : Covers K (Memory.header inputStart) 40) :
    Header s' program k data len := by
  have first := h.part 0 8
  rw [UInt64.add_zero] at first
  exact ⟨(same.readU64 first).trans header.program, (same.readU64 (h.part 8 8)).trans header.metas,
    (same.readU64 (h.part 16 8)).trans header.count, (same.readU64 (h.part 24 8)).trans header.data,
    (same.readU64 (h.part 32 8)).trans header.length⟩

private theorem writeback_le {old new : UInt64} {most : Nat} (a : old.toNat ≤ most) (b : new.toNat ≤ most) :
    (cpiWritebackDataLen old new).toNat ≤ most := by
  have : (cpiCappedDataLen old new).toNat ≤ most := by
    unfold cpiCappedDataLen
    repeat' split
    all_goals simp only [UInt64.le_iff_toNat_le, gt_iff_lt, UInt64.lt_iff_toNat_lt] at *; omega
  unfold cpiWritebackDataLen
  split
  · exact this
  · simp only [UInt64.le_iff_toNat_le] at *; omega

/-- An account of a call, and its permissions. -/
structure Passed where
  account : AccountView
  writable : UInt8
  signer : UInt8

abbrev Passing := Nat → Passed

/-- The first `n` accounts of `pass` are described for the next call. -/
def Described (input : Input) (s : SvmState) (infos : Ptr) (pass : Passing) (n : Nat) : Prop :=
  ∀ j < n, input.Has (pass j).account ∧ Slot s infos j (pass j).account ((pass j).writable) ((pass j).signer)

/-- `acc` was passed as an account the program called may write to. -/
def CanWrite (pass : Passing) (n : Nat) (acc : AccountView) : Prop :=
  ∃ j < n, (pass j).account = acc ∧ (pass j).writable ≠ 0

/-- A byte that no call to these accounts can change: not in the descriptions of the call, and not in an account passed
as writable, from its owner to the end of the room after its data. -/
def Spares (input : Input) (infos : Ptr) (pass : Passing) (n : Nat) (x : UInt64) : Prop :=
  Outside infos 3584 x ∧ Outside (Memory.header inputStart) 40 x ∧ Outside metasAt 0x400 x ∧
  ∀ acc, CanWrite pass n acc → x.toNat < acc.toNat + 40 ∨ acc.toNat + 88 + input.room acc ≤ x.toNat

/-- What a call says, as whoever is called gets it: the program, its accounts with whether each is writable and signs,
and the data. -/
structure Asks (call : CpiCall) (program : Key) (accounts : List (Key × Bool × Bool)) (data : List UInt8) : Prop where
  program : call.program = program.bytes
  accounts : call.accounts = accounts.map fun a => (a.1.bytes, a.2)
  data : call.data = data

def Passing.accounts (input : Input) (pass : Passing) (n : Nat) : List (Key × Bool × Bool) :=
  (List.range n).map fun j =>
    (key input.start (pass j).account.keyPtr, (pass j).writable != 0, (pass j).signer != 0)

/-- **A call changes nothing else.** After it, all of memory is as it was but for the accounts passed as writable and
the descriptions themselves, and even there only what the program called changed. The call is the one described. -/
theorem invoke_frame {infos : Ptr} {signers : UInt64} {pass : Passing} {s' : SvmState} {u : Unit}
    {program data len : UInt64} (r : Ready input sizes sp s) (top : infos.toNat + 3584 ≤ stackTop) (few : n ≤ 64)
    (described : Described input s infos pass n) (header : Header s program (.ofNat n) data len)
    (h : Memory.invoke inputStart infos (.ofNat n) signers s = .ok u s') :
    (∀ x, Spares input infos pass n x → s'.mem x = s.mem x) ∧
    (∀ x, (∀ inv, (input.start.cpiHandler s.mem inv).2 x = s.mem x) → s'.mem x = s.mem x) ∧
    (∀ {acc}, input.Has acc → size s' acc ≤ input.room acc) ∧
    s'.stackSp = s.stackSp ∧ s'.cpiHandler = s.cpiHandler ∧
    ∃ call, s'.cpiCalls = s.cpiCalls ++ [call] ∧
      Asks call (key s program) (pass.accounts input n) (memReadBytes s.mem data len.toNat) := by
  obtain ⟨rc, s₁, e, h⟩ := bind_ok h
  obtain ⟨-, rfl⟩ := require_ok h
  unfold sysInvokeSignedC at e
  have grows := @Input.Laid.grows _ r.laid
  rw [← r.solana] at grows
  rw [← r.solana]
  generalize same : s.cpiHandler = handler at e grows ⊢
  split at e
  · cases e
  dsimp only at e
  iterate 2 split at e; · cases e
  split at e
  · cases e
  rename_i succeeded
  simp only [bne_iff_ne, ne_eq, Decidable.not_not] at succeeded
  repeat (split at e; · cases e)
  cases e
  have count : (UInt64.ofNat n).toNat = n := by rw [UInt64.toNat_ofNat']; omega
  generalize hinv : decodeCpiInvocation s.mem _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ = inv at *
  generalize cpiModeOf s inv = mode at *
  have infos_ : inv.infos = decodeCpiInfos s.mem infos n := by rw [← hinv, ← count]; simp [decodeCpiInvocation, count]
  have metas_ : decodeCpiMetas s.mem inv.metasPtr inv.metasLen.toNat = (List.range n).map fun j =>
      { pubkeyPtr := (pass j).account.keyPtr, isWritable := (pass j).writable != 0, isSigner :=
          (pass j).signer != 0 } := by
    rw [← hinv]
    dsimp only [decodeCpiInvocation]
    rw [show memReadU64 s.mem (Memory.header inputStart + 16) = _ from header.count,
      show memReadU64 s.mem (Memory.header inputStart + 8) = _ from header.metas, count, decodeMetas_eq]
    apply List.map_congr_left
    intro j hj
    obtain ⟨-, slot⟩ := described j (List.mem_range.mp hj)
    dsimp only
    rw [show memReadU64 s.mem (metasAt + .ofNat (j * 16)) = _ from slot.metaKey,
      show s.mem (metasAt + .ofNat (j * 16) + 8) = _ from slot.writable,
      show s.mem (metasAt + .ofNat (j * 16) + 9) = _ from slot.signer]
  -- Where each window onto the caller's memory is.
  have windows : ∀ w ∈ (cpiActiveInfos s.mem inv).filterMap (cpiWriteWindowOf s.mem (handler s.mem inv).2 inv · mode),
      ∃ j < n, CanWrite pass n (pass j).account ∧ w.lamportsPtr = (pass j).account + 72 ∧
          w.ownerPtr = (pass j).account + 40 ∧
        w.infoPtr = infoAt infos j ∧ w.dataPtr = (pass j).account + 88 ∧ w.maxLen.toNat ≤ input.room (pass j).account ∧
        (memReadU64 (handler s.mem inv).2 ((pass j).account + 80)).toNat ≤ input.room (pass j).account := by
    intro w isWindow
    obtain ⟨info, active, isWindow⟩ := List.mem_filterMap.mp isWindow
    have isInfo := cpiActiveInfos_mem active
    have found := isInfo
    rw [infos_] at found
    obtain ⟨j, hj, found⟩ := decodeInfos_mem found
    obtain rfl := List.mem_singleton.mp found
    obtain ⟨has, slot⟩ := described j hj
    unfold cpiWriteWindowOf at isWindow
    split at isWindow
    · cases isWindow
    rename_i allows
    cases isWindow
    -- It is writable only if the call says so, and no two accounts have the same address.
    have writes : CanWrite pass n (pass j).account := by
      unfold cpiMetaAllowsWrite at allows
      split at allows
      · cases allows rfl
      simp only [Bool.not_eq_true', Bool.not_eq_false] at allows
      obtain ⟨m, isMeta, allowed⟩ := List.any_eq_true.mp allows
      rw [metas_] at isMeta
      obtain ⟨k, hk, rfl⟩ := List.mem_map.mp isMeta
      have hk := List.mem_range.mp hk
      obtain ⟨has', slot'⟩ := described k hk
      simp only [Bool.and_eq_true, bne_iff_ne] at allowed
      obtain ⟨on, same⟩ := allowed
      have same := mem_key same
      rw [show memReadU64 s.mem (infoAt infos j) = _ from slot.key, r.keys has, r.keys has'] at same
      exact ⟨k, hk, (r.laid.distinct has has' same).symm, on⟩
    have fits := Nat.le_trans (Nat.le_of_eq (r.sizes has)) (r.fits has)
    have length : memReadU64 s.mem (infoAt infos j + 16) = _ := slot.length
    obtain ⟨g₁, g₂⟩ := grows succeeded isInfo has slot.lamports (by rw [length]; exact fits) fits
    refine ⟨j, hj, writes, slot.lamports, slot.owner, rfl, slot.data, ?_, g₂⟩
    dsimp only
    split
    · refine writeback_le ?_ g₁
      rw [length]; exact fits
    · exact Nat.zero_le _
  generalize (cpiActiveInfos s.mem inv).filterMap _ = all at *
  have left : ∀ x, (∀ inv, (handler s.mem inv).2 x = s.mem x) → (handler s.mem inv).2 x = s.mem x := fun _ h => h inv
  generalize (handler s.mem inv).2 = proposed at *
  have places : ∀ w ∈ all, ∀ x : UInt64, w.contains x = true → ∃ j < n, CanWrite pass n (pass j).account ∧
      w.lamportsPtr = (pass j).account + 72 ∧
      (memReadU64 proposed ((pass j).account + 80)).toNat ≤ input.room (pass j).account ∧
      ((infos.toNat ≤ x.toNat ∧ x.toNat < infos.toNat + 3584) ∨
        ((pass j).account.toNat + 40 ≤ x.toNat ∧ x.toNat < (pass j).account.toNat + 80) ∨
        (w.isOwned = true ∧ (pass j).account.toNat + 80 ≤ x.toNat ∧
          x.toNat < (pass j).account.toNat + 88 + input.room (pass j).account)) := by
    intro w isWindow x touches
    obtain ⟨j, hj, writes, lamports, owner, info, data_, long, grown⟩ := windows w isWindow
    refine ⟨j, hj, writes, lamports, grown, ?_⟩
    have bounds := r.laid.bounds (described j hj).1
    have place_ := infoAt_nat (infos := infos) (j := j) (by omega) top
    unfold CpiWriteWindow.contains at touches
    rw [lamports, owner, info, data_] at touches
    simp only [Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, UInt64.lt_iff_toNat_lt] at touches
    have h80 : ((pass j).account + 72 + 8).toNat = (pass j).account.toNat + 80 := by place
    have h72 : ((pass j).account + 72).toNat = (pass j).account.toNat + 72 := by place
    have h40 : ((pass j).account + 40).toNat = (pass j).account.toNat + 40 := by place
    have h88 : ((pass j).account + 88).toNat = (pass j).account.toNat + 88 := by place
    have h16 : (infoAt infos j + 16).toNat = infos.toNat + j * 56 + 16 := by
      rw [add_nat (by rw [place_]; change _ + 16 < _; omega), place_]; rfl
    rcases touches with ⟨-, t⟩ | ⟨own, ((t | t) | t) | t⟩
    · have := within_sub t (by rw [h72]; simp; omega); simp only [UInt64.reduceToNat] at this; omega
    · have := within_sub t (by rw [h40]; simp; omega); simp only [UInt64.reduceToNat] at this; omega
    · have := within_sub t (by rw [h16]; simp; omega); simp only [UInt64.reduceToNat] at this; omega
    · have := within_sub t (by rw [h80]; simp; omega); simp only [UInt64.reduceToNat] at this
      exact .inr (.inr ⟨own, by omega, by omega⟩)
    · have := within_sub t (by rw [h88]; omega); exact .inr (.inr ⟨own, by omega, by omega⟩)
  refine ⟨fun x ⟨buffer, _, _, spared⟩ => ?_, fun x h => ?_, fun {acc} has => ?_, rfl, rfl, _, rfl, ?_⟩
  · show (if _ then _ else _) = _
    split
    · rename_i touched
      obtain ⟨w, isWindow, touches⟩ := List.any_eq_true.mp touched
      obtain ⟨j, hj, writes, -, -, at_⟩ := places w isWindow x touches
      have := spared _ writes
      unfold Outside at buffer
      omega
    · rfl
  · show (if _ then _ else _) = _
    split
    · exact left x h
    · rfl
  · have b := r.laid.bounds has
    have at_ : (acc + 80).toNat = acc.toNat + 80 := by place
    unfold size
    by_cases touched : ∃ x : UInt64, (acc.toNat + 80 ≤ x.toNat ∧ x.toNat < acc.toNat + 88) ∧
        all.any (·.contains x) = true
    · -- A call that can change any of a length can change all of it, and then it is what the program called left.
      obtain ⟨x, in_, touched⟩ := touched
      obtain ⟨w, isWindow, touches⟩ := List.any_eq_true.mp touched
      obtain ⟨j, hj, -, lamports, grown, places⟩ := places w isWindow x touches
      have other := r.laid.bounds (described j hj).1
      obtain same : (pass j).account = acc := by
        apply Decidable.byContradiction
        intro ne
        have := r.laid.apart (described j hj).1 has ne
        omega
      rw [same] at lamports grown places
      have own : w.isOwned = true := by rcases places with p | p | p <;> first | omega | exact p.1
      refine Nat.le_trans (Nat.le_of_eq (congrArg UInt64.toNat ?_)) grown
      refine readU64_eq_of_memEqRange (s2 := { s with mem := proposed }) (a := acc + 80) (by omega) fun y hy => ?_
      show (if _ then _ else _) = _
      rw [ite_eq_left]
      refine List.any_eq_true.mpr ⟨w, isWindow, ?_⟩
      unfold CpiWriteWindow.contains inSpan at *
      rw [own, lamports, show acc + 72 + 8 = acc + 80 by rw [UInt64.add_assoc]; rfl]
      have : y - (acc + 80) < 8 := by
        rw [UInt64.lt_iff_toNat_lt, UInt64.toNat_sub]
        simp only [UInt64.reduceToNat] at *
        omega
      simp [this]
    · refine Nat.le_trans (Nat.le_of_eq (congrArg UInt64.toNat ?_))
        (Nat.le_trans (Nat.le_of_eq (r.sizes has)) (r.fits has))
      refine readU64_eq_of_memEqRange (by omega) fun y hy => ?_
      unfold inSpan at hy
      show (if _ then _ else _) = _
      rw [ite_eq_right]
      exact fun t => touched ⟨y, by simp only [UInt64.reduceToNat] at hy; omega, t⟩
  · unfold cpiCallOf
    rw [metas_]
    refine ⟨?_, ?_, ?_⟩
    · rw [← hinv, ← key_bytes]; dsimp only [decodeCpiInvocation]
      rw [show memReadU64 s.mem (Memory.header inputStart) = _ from header.program]
    · unfold Passing.accounts
      rw [List.map_map, List.map_map]
      apply List.map_congr_left
      intro j hj
      dsimp only [Function.comp]
      rw [key_bytes, r.keys (described j (List.mem_range.mp hj)).1]
    · rw [← hinv]; dsimp only [decodeCpiInvocation]
      rw [show memReadU64 s.mem (Memory.header inputStart + 24) = _ from header.data,
        show memReadU64 s.mem (Memory.header inputStart + 32) = _ from header.length]

end Vault
