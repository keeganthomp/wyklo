import Vault.Proofs.Frame
import Vault.Proofs.MemoryChecks

/-! # What the program tells Solana when it calls another program -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p : Ptr} {n : Nat}

/-! ## Reading back what was written -/

section
variable {a b : UInt64} {s : SvmState}

theorem read64_write8 {v : UInt8} (h : a.toNat < b.toNat ∨ b.toNat + 8 ≤ a.toNat) (wrap : b.toNat + 8 ≤ 2 ^ 64) :
    (s.writeU8 a v).readU64 b = s.readU64 b := Wrote.store8.readU64 wrap (by omega)
theorem read64_write64 {v : UInt64} (h : a.toNat + 8 ≤ b.toNat ∨ b.toNat + 8 ≤ a.toNat) (wa : a.toNat + 8 ≤ 2 ^ 64)
    (wrap : b.toNat + 8 ≤ 2 ^ 64) : (s.writeU64 a v).readU64 b = s.readU64 b :=
        (Wrote.store64 wa).readU64 wrap (by omega)
theorem read8_write8 {v : UInt8} (h : a.toNat ≠ b.toNat) : (s.writeU8 a v).readU8 b = s.readU8 b :=
  Wrote.store8.readU8 (by omega)
end

/-- Read back through writes to other places. -/
macro "readback" : tactic => `(tactic| (
  repeat rw [read64_write8 (by omega) (by omega)]
  repeat rw [read64_write64 (by omega) (by omega) (by omega)]
  rw [SvmState.readU64_writeU64_same]))

/-- Where a call's accounts are described: on the stack, in a buffer made for it. -/
structure Buffer (infos : Ptr) (sp : Nat) : Prop where
  low : sp ≤ infos.toNat
  high : infos.toNat + 3584 ≤ stackTop

/-- The bytes that describing account `j` leaves alone. -/
def Beside (infos : Ptr) (j : Nat) (x : UInt64) : Prop := Outside (infoAt infos j) 56 x ∧ Outside (metaAt j) 16 x

theorem beside_holds {infos : Ptr} {j k : Nat} (b : infos.toNat + 3584 ≤ stackTop) (hj : j < 64) (hk : k < 64)
    (ne : k ≠ j) : Holds (Beside infos j) infos k := by
  have := infoAt_nat (infos := infos) hj b; have := infoAt_nat (infos := infos) hk b
  have := metaAt_nat hj; have := metaAt_nat hk
  refine ⟨⟨by omega, fun x _ _ => ⟨?_, ?_⟩⟩, ⟨by omega, fun x _ _ => ⟨?_, ?_⟩⟩⟩ <;> unfold Outside <;> omega

/-- What a part that writes leaves behind can be read off a run of it. -/
theorem Writes.leaves {m : SolanaM Unit} {P : SvmState → Prop} (w : Writes input sizes sp p n m s)
    (h : ∀ {u s'}, m s = .ok u s' → P s') :
    Safe input m s fun _ s' => Ready input sizes sp s' ∧ Wrote p n s s' ∧ P s' :=
  ⟨w.1, fun e => ⟨(w.2 e).1, (w.2 e).2, h e⟩⟩

theorem writeMeta_safe {acc : AccountView} {w g : UInt8} (r : Ready input sizes sp s)
    (free : Free input sizes sp p 16) :
    Safe input (CPI.writeMeta p acc w g) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 16 s s' ∧
      s'.readU64 p = acc.keyPtr ∧ s'.readU8 (p + 8) = w ∧ s'.readU8 (p + 9) = g := by
  have wrap := (free.within r.laid r.fits).1
  unfold CPI.writeMeta storeU64 storeU8
  refine Writes.leaves ?_ fun h => ?_
  · exact Writes.bind (r.put64 free 0) fun _ r => Writes.bind (r.put8 free 8) fun _ r => r.put8 free 9
  iterate 2 step e h; cases e
  cases h
  have p8 : (p + 8).toNat = p.toNat + 8 := add_nat (by simp only [UInt64.reduceToNat]; omega)
  have p9 : (p + 9).toNat = p.toNat + 9 := add_nat (by simp only [UInt64.reduceToNat]; omega)
  simp only [UInt64.add_zero]
  refine ⟨?_, ?_, readU8_writeU8_same _ _ _⟩
  · rw [read64_write8 (by omega) (by omega), read64_write8 (by omega) (by omega), SvmState.readU64_writeU64_same]
  · rw [read8_write8 (by omega), readU8_writeU8_same]

private theorem info_places {p : Ptr} (h : p.toNat + 56 < 2 ^ 64) :
    (p + 8).toNat = p.toNat + 8 ∧ (p + 16).toNat = p.toNat + 16 ∧ (p + 24).toNat = p.toNat + 24 ∧
    (p + 32).toNat = p.toNat + 32 ∧ (p + 40).toNat = p.toNat + 40 ∧ (p + 48).toNat = p.toNat + 48 ∧
    (p + 49).toNat = p.toNat + 49 ∧ (p + 50).toNat = p.toNat + 50 := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩ <;> exact add_nat (by simp only [UInt64.reduceToNat]; omega)

private theorem info_reads {p k l d a o : UInt64} {x y z : UInt8} (wrap : p.toNat + 56 < 2 ^ 64) :
    let s' := ((((((((s.writeU64 p k).writeU64 (p + 8) l).writeU64 (p + 16) d).writeU64 (p + 24) a).writeU64
        (p + 32) o).writeU64
      (p + 40) 0).writeU8 (p + 48) x).writeU8 (p + 49) y).writeU8 (p + 50) z
    s'.readU64 p = k ∧ s'.readU64 (p + 8) = l ∧ s'.readU64 (p + 16) = d ∧ s'.readU64 (p + 24) = a ∧
        s'.readU64 (p + 32) = o := by
  obtain ⟨p8, p16, p24, p32, p40, p48, p49, p50⟩ := info_places wrap
  dsimp only
  refine ⟨?_, ?_, ?_, ?_, ?_⟩ <;> readback

theorem writeAccountInfo_safe {acc : AccountView} (r : Ready input sizes sp s) (free : Free input sizes sp p 56)
    (has : input.Has acc) :
    Safe input (CPI.writeAccountInfo p acc) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 56 s s' ∧
      s'.readU64 p = acc.keyPtr ∧ s'.readU64 (p + 8) = acc + 72 ∧ s'.readU64 (p + 16) = s.readU64 (acc + 80) ∧
      s'.readU64 (p + 24) = acc + 88 ∧ s'.readU64 (p + 32) = acc + 40 := by
  have wrap := (free.within r.laid r.fits).1
  unfold CPI.writeAccountInfo AccountView.dataLen storeU64 storeU8
  refine .load64 (r.allow (has.header r.laid _ 8)) <| .load8 (r.allow (has.header r.laid _ 1)) ?_
  refine .load8 (r.allow (has.header r.laid _ 1)) <| .load8 (r.allow (has.header r.laid _ 1)) ?_
  refine Writes.leaves ?_ fun h => ?_
  · refine Writes.bind (r.put64 free 0) fun _ r => Writes.bind (r.put64 free 8) fun _ r => ?_
    refine Writes.bind (r.put64 free 16) fun _ r => Writes.bind (r.put64 free 24) fun _ r => ?_
    refine Writes.bind (r.put64 free 32) fun _ r => Writes.bind (r.put64 free 40) fun _ r => ?_
    exact Writes.bind (r.put8 free 48) fun _ r => Writes.bind (r.put8 free 49) fun _ r => r.put8 free 50
  iterate 8 step e h; cases e
  cases h
  rw [UInt64.add_zero]
  exact info_reads wrap

/-- Making `acc` account `j` of the next call. -/
theorem pass_safe {infos : Ptr} {i : UInt64} {acc : AccountView} {w g : UInt8} {j : Nat} (r : Ready input sizes sp s)
    (b : Buffer infos sp) (few : j < 64) (hi : i.toNat = j) (has : input.Has acc) :
    Safe input (Memory.pass inputStart infos i acc w g) s fun _ s' =>
      Ready input sizes sp s' ∧ Slot s' infos j acc w g ∧ Same (Beside infos j) s s' := by
  obtain rfl : i = .ofNat j := by rw [← hi, UInt64.ofNat_toNat]
  have masked : (UInt64.ofNat j &&& 63) = .ofNat j := by
    apply UInt64.toNat_inj.mp
    rw [UInt64.toNat_and, hi]
    exact Nat.and_two_pow_sub_one_of_lt_two_pow (n := 6) few
  have m := metaAt_nat few
  have i := infoAt_nat (infos := infos) few b.high
  have low := b.low; have high := b.high
  have bounds := r.laid.bounds has
  unfold Memory.pass
  rw [masked, show Memory.metas inputStart + .ofNat j * 16 = metaAt j by unfold metaAt; rw [UInt64.ofNat_mul]; rfl,
    show infos + .ofNat j * 56 = infoAt infos j by unfold infoAt; rw [UInt64.ofNat_mul]; rfl]
  refine (writeMeta_safe r (.heap (by omega) (by omega))).bind fun _ s₁ ⟨r₁, wm, mk, mw, mg⟩ => ?_
  refine (writeAccountInfo_safe r₁ (.stack (by omega) (by omega)) has).imp fun _ s' ⟨r', wi, k, l, d, a, o⟩ =>
      ⟨r', ?_, ?_⟩
  · have at_ : (acc + 80).toNat = acc.toNat + 80 := by place
    have m8 : (metaAt j + 8).toNat = (metaAt j).toNat + 8 := add_nat (by simp only [UInt64.reduceToNat]; omega)
    have m9 : (metaAt j + 9).toNat = (metaAt j).toNat + 9 := add_nat (by simp only [UInt64.reduceToNat]; omega)
    exact ⟨k, l, by rw [d, wi.readU64 (by omega) (by omega)], a, o, (wi.readU64 (by omega) (by omega)).trans mk,
      (wi.readU8 (by omega)).trans mw, (wi.readU8 (by omega)).trans mg⟩
  · exact (wm.toSame.sub fun _ h => h.2).trans (wi.toSame.sub fun _ h => h.1)

/-- Two sound states agree on how long the accounts are. -/
theorem Ready.lengths {s' : SvmState} {sp' : Nat} {acc : AccountView} (r : Ready input sizes sp s)
    (r' : Ready input sizes sp' s')
    (has : input.Has acc) : s'.readU64 (acc + 80) = s.readU64 (acc + 80) :=
  UInt64.toNat_inj.mp ((r'.sizes has).trans (r.sizes has).symm)

theorem Described.same {K : UInt64 → Prop} {s' : SvmState} {sp' : Nat} {infos : Ptr} {pass : Passing}
    (d : Described input s infos pass n) (r : Ready input sizes sp s) (r' : Ready input sizes sp' s')
        (same : Same K s s')
    (h : ∀ j < n, Holds K infos j) : Described input s' infos pass n := fun j hj =>
  have ⟨has, slot⟩ := d j hj
  ⟨has, slot.same same (h j hj) (r.lengths r' has)⟩

/-- Describing one more account. -/
theorem Described.next {s' : SvmState} {infos : Ptr} {pass : Passing} {j : Nat} (d : Described input s infos pass j)
    (r : Ready input sizes sp s) (b : infos.toNat + 3584 ≤ stackTop) (few : j < 64) (has : input.Has (pass j).account)
    (h : Ready input sizes sp s' ∧ Slot s' infos j (pass j).account (pass j).writable (pass j).signer ∧
      Same (Beside infos j) s s') : Described input s' infos pass (j + 1) := fun k hk => by
  rcases Nat.lt_or_ge k j with l | l
  · exact d.same r h.1 h.2.2 (fun k hk => beside_holds b few (by omega) (by omega)) k l
  · obtain rfl : k = j := by omega
    exact ⟨has, h.2.1⟩

end Vault
