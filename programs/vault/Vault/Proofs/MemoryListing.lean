import Vault.Proofs.MemoryOwner

/-! # What listing a token touches -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}
  {infos data : Ptr} {len : UInt64}

/-- An address that was found is written down with its bump, and nothing else is. -/
theorem foundAddress_safe {bump : Ptr} {found : Option (List UInt8 × UInt8)} {c : UInt64} {s' : SvmState}
    (r : Ready input sizes sp s) (free : Free input sizes sp p 32) (freeBump : Free input sizes sp bump 1)
    (low : p.toNat + 32 ≤ 0x400000000) (lowBump : bump.toNat + 1 ≤ 0x400000000)
    (long : ∀ {digest b}, found = some (digest, b) → digest.length = 32)
        (h : applyPdaResult p bump s found = .ok c s') :
    Ready input sizes sp s' ∧ Same Handed s s' := by
  unfold applyPdaResult at h
  split at h
  · cases h; exact ⟨r, .refl⟩
  rename_i digest b
  split at h
  · cases h
  cases h
  have w₁ : Wrote bump 1 s (s.writeU8 bump b) := .store8
  have w₂ : Wrote p 32 _ ((s.writeU8 bump b).writeBytes p digest) := .hash (long rfl) (by omega)
  exact ⟨(r.wrote freeBump w₁).wrote free w₂, (w₁.handed lowBump).trans (w₂.handed low)⟩

/-- Finding an address writes the address and its bump. -/
theorem findAddress_safe {seeds count programId bump : Ptr} (r : Ready input sizes sp s)
    (free : Free input sizes sp p 32)
    (freeBump : Free input sizes sp bump 1) (low : p.toNat + 32 ≤ 0x400000000)
        (lowBump : bump.toNat + 1 ≤ 0x400000000) :
    Safe input (sysTryFindProgramAddress seeds count programId p bump) s fun _ s' =>
      Ready input sizes sp s' ∧ Same Handed s s' := by
  refine ⟨.findAddress, fun h => ?_⟩
  unfold sysTryFindProgramAddress at h
  split at h
  · cases h
  generalize decodeSignerSeedGroup s.mem seeds count.toNat = decoded at h
  match decoded with
  | none => cases h
  | some seedBytes =>
    dsimp only at h
    split at h
    · cases h; exact ⟨r, .refl⟩
    dsimp only [tryFindPdaDecoded] at h
    have long := @tryFindPda_some_spec seedBytes (s.readBytes programId 32)
    generalize tryFindPda seedBytes (s.readBytes programId 32) = found at h long
    exact foundAddress_safe r free freeBump low lowBump (fun e => (long e).2.2.2.1) h

/-- **Listing a token** changes nothing but the listing, and signs for nothing but creating it. -/
theorem list_safe (g : Begun input infos data len s) (count : input.count = 6) (long : len = listSize) :
    Safe input (list inputStart infos data (data + len)) s fun _ s' =>
      Settles input (input.account 3) listingSize (key s (data + len)) s s' := by
  obtain ⟨r, b, fresh, -, -, -⟩ := id g
  have at_ : ∀ {sizes sp} (k : UInt64) (n : Nat), k.toNat + n ≤ 41 → Within input sizes sp (data + k) n := fun k n h =>
    (g.within _ _).part k n (by rw [long]; exact Nat.le_trans h (by decide))
  unfold list loadU64 storeU32
  refine r.account 0 0 (by omega) fun u => r.account 1 1 (by omega) fun o => r.account 2 2 (by omega) fun c => ?_
  refine .read requireUpgrader_reads (requireUpgrader_inside r u o c g.program) fun _ _ => ?_
  refine r.account 3 3 (by omega) fun l => r.account 4 4 (by omega) fun m => ?_
  refine (unixTime_safe r (by decide)).bind fun now s₁ ⟨r, w, _⟩ => ?_
  have same := Kept.handed w
  have b : Buffer infos (inner - 40) := ⟨by have := b.low; omega, b.high⟩
  have none : Settles input (input.account 3) listingSize (key s (data + len)) s s₁ :=
    ⟨fun x h => same.mem x h.1, .inl same.calls⟩
  refine r.compare (l.header r.laid _ 32) g.program fun _ => ?_
  split
  case' isTrue =>
    have places : ∀ {q : Ptr} (n : Nat), heapStart + 0x110 ≤ q.toNat → q.toNat + n ≤ heapStart + 0x8000 →
      Free input (size input.start) (inner - 40) q n := fun n a b => .heap a b
    refine Safe.bind (r.store32 (places 4 (by decide) (by decide))) fun _ s₂ ⟨r, w₁⟩ => ?_
    refine Safe.bind (seeds_safe r) fun _ s₃ ⟨r, w₂⟩ => ?_
    refine (findAddress_safe r (places 32 (by decide) (by decide)) (places 1 (by decide) (by decide)) (by decide)
      (by decide)).bind fun _ s₄ ⟨r, w₃⟩ => .check fun _ => ?_
    refine Safe.bind (seeds_safe r) fun _ s₅ ⟨r, w₄⟩ => ?_
    refine (create_safe r b l g.program g.programHanded).bind fun _ s₆ ⟨r, full, asked⟩ => ?_
    have same : Same Handed s s₅ := same.trans <| (w₁.handed (by decide)).trans <| (w₂.handed (by decide)).trans <|
      w₃.trans (w₄.handed (by decide))
    have none : Settles input (input.account 3) listingSize (key s (data + len)) s s₆ :=
        .asked asked same g.programHanded
    refine (r.copyData l 0 (by rw [full]; decide) (m.header r.laid _ 32)).bind fun _ s₇ ⟨r, w⟩ => ?_
    have none := none.next w
  all_goals
    refine .read requireListing_reads (requireListing_inside r l m g.program) fun _ listed => ?_
    have full : _ = 80 := (r.sizes l).symm.trans (congrArg UInt64.toNat listed.size)
    refine (r.copyData l _ (by rw [full]; decide) (at_ 1 32 (by decide))).bind fun _ _ ⟨r, w₁⟩ => ?_
    refine .load64 (r.allow (at_ _ 8 (by decide))) ?_
    refine (r.putData64 l _ (by rw [full]; decide)).bind fun _ _ ⟨r, w₂⟩ => ?_
    refine (r.putData64 l _ (by rw [full]; decide)).imp fun _ _ ⟨r, w₃⟩ => ?_
    exact none.next (w₁.trans (w₂.trans w₃))

end Vault
