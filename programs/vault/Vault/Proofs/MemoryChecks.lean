import Vault.Proofs.Memory
import Vault.Proofs.Trading

/-! # The checks stay inside memory -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}

/-! ## Steps -/

section
variable {β : Type} {R : β → SvmState → Prop}

theorem Safe.read {α : Type} {m : SolanaM α} {P : SvmState → α → Prop} {f : α → SolanaM β} (r : Reads m P)
    (i : Inside input m s) (h : ∀ a, P s a → Safe input (f a) s R) : Safe input (m >>= f) s R :=
  .bind (.reads r i) fun _ _ ⟨e, v⟩ => e ▸ h _ v

/-- A check that comes last. -/
theorem Safe.last {c : Bool} {e : UInt64} : Safe input (SolanaM.require c e) s fun _ _ => True :=
  ⟨.require, fun _ => trivial⟩

theorem Ready.account {f : AccountView → SolanaM β} (r : Ready input sizes sp s) (i : UInt64) (n : Nat)
    (h : n < input.count)
    (k : input.Has (input.account n) → Safe input (f (input.account n)) s R) (same : i.toNat = n := by rfl) :
    Safe input (Memory.account inputStart i >>= f) s R := by
  subst same
  have := r.small
  refine .read account_reads ?_ fun a e => ?_
  · have at_ : (Memory.table inputStart + i * 4 + 0).toNat = heapStart + 0x10 + i.toNat * 4 := by
      unfold Memory.table Memory.scratch
      rw [show inputStart - 0xfffffff0 = 0x300000010 from rfl]
      simp only [UInt64.toNat_add, UInt64.toNat_mul, UInt64.reduceToNat]
      omega
    exact .bind (.load32 (r.allow ⟨by omega, _, _, .heap, by omega, by omega⟩)) fun _ => .pure
  · have at_ := r.table _ h
    rw [UInt64.ofNat_toNat] at at_
    rw [e, at_]
    exact k (r.laid.has h)

/-- Reading how long an account is. -/
theorem Ready.length {f : UInt64 → SolanaM β} {acc : AccountView} (r : Ready input sizes sp s) (has : input.Has acc)
    (h : ∀ len : UInt64, len.toNat = sizes acc → Safe input (f len) s R) : Safe input (acc.dataLen >>= f) s R :=
  .load64 (r.allow (has.header r.laid _ 8)) (h _ (r.sizes has))

theorem Ready.compare {f : Bool → SolanaM β} (r : Ready input sizes sp s) (a : Within input sizes sp p 32)
    (b : Within input sizes sp q 32) (h : ∀ same, Safe input (f same) s R) : Safe input (pubkeyEq p q >>= f) s R :=
  .read pubkeyEq_reads (pubkeyEq_inside (r.allow a) (r.allow b)) fun _ _ => h _

theorem Ready.is {f : Bool → SolanaM β} {k : Key} (r : Ready input sizes sp s) (a : Within input sizes sp p 32)
    (h : ∀ same, (same = true → key s p = k) → Safe input (f same) s R) : Safe input (keyIs p k >>= f) s R :=
  .read keyIs_reads (keyIs_inside (r.allow a)) h
end

theorem isSigner_inside {acc : AccountView} (r : Ready input sizes sp s) (has : input.Has acc) :
    Inside input acc.isSigner s := .bind (.load8 (r.allow (has.header r.laid _ 1))) fun _ => .pure

/-! ## Vaults, listings and token accounts -/

theorem requireVault_inside {vault signer : AccountView} {offset : UInt64} {programId : Ptr}
    (r : Ready input sizes sp s) (v : input.Has vault) (g : input.Has signer)
        (program : Within input sizes sp programId 32)
    (small : offset.toNat ≤ 88) : Inside input (requireVault vault signer offset programId) s := by
  suffices Safe input (requireVault vault signer offset programId) s fun _ _ => True from this.1
  unfold requireVault
  refine r.compare (v.header r.laid _ 32) program fun _ => .check fun _ => r.length v fun len e => .check fun full => ?_
  have : sizes vault = 121 := by rw [← e, beq_iff_eq.mp full]; rfl
  refine .read isSigner_reads (isSigner_inside r g) fun _ _ => .check fun _ => ?_
  exact r.compare (g.header r.laid _ 32) (v.field r.laid _ 32 (by omega) (by omega)) fun _ => .last

theorem requireListing_inside {listing mint : AccountView} {programId : Ptr} (r : Ready input sizes sp s)
    (l : input.Has listing) (m : input.Has mint) (program : Within input sizes sp programId 32) :
    Inside input (requireListing listing mint programId) s := by
  suffices Safe input (requireListing listing mint programId) s fun _ _ => True from this.1
  unfold requireListing
  refine r.compare (l.header r.laid _ 32) program fun _ => .check fun _ => r.length l fun len e => .check fun full => ?_
  have : sizes listing = 80 := by rw [← e, beq_iff_eq.mp full]; rfl
  exact r.compare (l.field r.laid _ 32 (by rw [this]; decide)) (m.header r.laid _ 32) fun _ => .last

theorem requireUpgrader_inside {signer program code : AccountView} {programId : Ptr} (r : Ready input sizes sp s)
    (g : input.Has signer) (o : input.Has program) (c : input.Has code) (self : Within input sizes sp programId 32) :
    Inside input (requireUpgrader signer program code programId) s := by
  suffices Safe input (requireUpgrader signer program code programId) s fun _ _ => True from this.1
  unfold requireUpgrader
  refine .read isSigner_reads (isSigner_inside r g) fun _ _ => .check fun _ => ?_
  refine r.compare (o.header r.laid _ 32) self fun _ => .check fun _ => r.length o fun len e => .check fun full => ?_
  have : sizes program = 36 := by rw [← e, beq_iff_eq.mp full]; rfl
  refine r.compare (c.header r.laid _ 32) (o.field r.laid _ 32 (by rw [this]; decide)) fun _ => .check fun _ => ?_
  refine r.length c fun len e => .check fun full => ?_
  have full := UInt64.le_iff_toNat_le.mp (of_decide_eq_true full)
  have : 45 ≤ sizes code := by rw [← e]; exact full
  refine .load8 (r.allow (c.data r.laid _ 1 (by simp only [UInt64.reduceToNat]; omega))) <| .check fun _ => ?_
  exact r.compare (g.header r.laid _ 32) (c.field r.laid _ 32 (by simp only [UInt64.reduceToNat]; omega))
    fun _ => .last

theorem isTokenProgram_inside (a : Allowed input s p 32) : Inside input (isTokenProgram p) s := by
  unfold isTokenProgram
  refine .bind (keyIs_inside a) fun e => ?_
  obtain ⟨rfl, -⟩ := keyIs_reads.ok e
  split
  · exact .pure
  · exact keyIs_inside a

theorem requireTokenAccount_inside {acc : AccountView} (r : Ready input sizes sp s) (a : input.Has acc) :
    Inside input (requireTokenAccount acc) s := by
  suffices Safe input (requireTokenAccount acc) s fun _ _ => True from this.1
  unfold requireTokenAccount
  refine .read isTokenProgram_reads (isTokenProgram_inside (r.allow (a.header r.laid _ 32))) fun _ _ => .check fun _ =>
      ?_
  exact r.length a fun _ _ => .last

theorem TokenAccount.long {acc : AccountView} (t : TokenAccount s acc) (r : Ready input sizes sp s)
    (a : input.Has acc) : 165 ≤ sizes acc := by
  rw [← r.sizes a]; exact UInt64.le_iff_toNat_le.mp t.size

theorem requireSoleControl_inside {acc owner : AccountView} (r : Ready input sizes sp s) (a : input.Has acc)
    (o : input.Has owner) : Inside input (requireSoleControl acc owner) s := by
  suffices Safe input (requireSoleControl acc owner) s fun _ _ => True from this.1
  unfold requireSoleControl
  refine .read requireTokenAccount_reads (requireTokenAccount_inside r a) fun _ t => ?_
  have := t.long r a
  refine r.compare (a.field r.laid _ 32 (Nat.le_trans (by decide) this)) (o.header r.laid _ 32) fun _ => .check fun _ =>
      ?_
  refine .load8 (r.allow (a.data r.laid _ 1 (Nat.le_trans (by decide) this))) <| .check fun _ => ?_
  refine .load32 (r.allow (a.data r.laid _ 4 (Nat.le_trans (by decide) this))) <| .check fun _ => ?_
  exact .load32 (r.allow (a.data r.laid _ 4 (Nat.le_trans (by decide) this))) <| .last

theorem held_inside {acc : AccountView} (r : Ready input sizes sp s) (a : input.Has acc) (full : 165 ≤ sizes acc) :
    Inside input (held acc) s := by
  suffices Safe input (held acc) s fun _ _ => True from this.1
  unfold held
  refine .load32 (r.allow (a.data r.laid _ 4 (Nat.le_trans (by decide) full))) ?_
  split
  · exact ⟨.load64 (r.allow (a.header r.laid _ 8)), fun _ => trivial⟩
  · exact ⟨.load64 (r.allow (a.data r.laid _ 8 (Nat.le_trans (by decide) full))), fun _ => trivial⟩

/-! ## Prices -/

theorem readPrice_inside {vault update : AccountView} {last now : UInt64} {highest : Bool}
    (r : Ready input sizes sp s) (v : input.Has vault) (open_ : sizes vault = 121) (u : input.Has update)
    (h : last.toNat + 4 ≤ 121 := by decide) :
    Safe input (readPrice vault update last now highest) s fun price s' =>
      s = s' ∧ Priced s vault update last (key s (field update PriceField.feed)) now highest price ∧
        sizes update = 134 := by
  suffices Safe input (readPrice vault update last now highest) s fun _ _ => sizes update = 134 from
    ⟨this.1, fun h => ⟨(readPrice_ok h).1, (readPrice_ok h).2, this.2 h⟩⟩
  unfold readPrice
  refine r.is (u.header r.laid _ 32) fun _ _ => .check fun _ => r.length u fun len e => .check fun full => ?_
  have full : sizes update = 134 := by rw [← e, beq_iff_eq.mp full]; rfl
  have at_ : ∀ k : UInt64, ∀ n, k.toNat + n ≤ 134 → Allowed input s (update + (ABI.accDataOffset + k)) n := fun k n h =>
    r.allow (u.data r.laid k n (by omega) (by omega))
  refine .load64 (at_ _ 8 (by decide)) <| .check fun _ => .load8 (at_ _ 1 (by decide)) <| .check fun _ => ?_
  refine .load64 (at_ _ 8 (by decide)) <| .check fun _ => .load64 (at_ _ 8 (by decide)) <| .check fun _ => ?_
  refine .load64 (at_ _ 8 (by decide)) <| .check fun _ => .check fun _ => ?_
  exact .load32 (r.allow (v.data r.laid _ 4 (by rw [open_]; exact h) (by omega))) <| .check fun _ => .any full

theorem mulDiv64_inside {a b d : UInt64} : Inside input (Math.mulDiv64 a b d) s := by
  -- No loads or stores: it is always one answer or one error.
  have : Math.mulDiv64 a b d = if d ≠ 0 ∧ a.toNat * b.toNat / d.toNat < 2 ^ 64 then
      pure (UInt64.ofNat (a.toNat * b.toNat / d.toNat)) else SolanaM.fail Err.arithmeticOverflow := by
    funext s; rw [Math.mulDiv64_eval]; split <;> rfl
  rw [this]
  split
  · exact .pure
  · exact .fail

theorem mulDiv64Ceil_inside {a b d : UInt64} : Inside input (Math.mulDiv64Ceil a b d) s := by
  unfold Math.mulDiv64Ceil checkedAdd64
  repeat' first
    | exact .pure
    | exact .require
    | exact mulDiv64_inside
    | refine .bind ?_ fun _ => ?_
    | split

theorem perToken_inside {mint listing : AccountView} {now price : UInt64} {up : Bool} (r : Ready input sizes sp s)
    (m : input.Has mint) (l : input.Has listing) (listed : sizes listing = 80) :
    Inside input (perToken mint listing now price up) s := by
  suffices Safe input (perToken mint listing now price up) s fun _ _ => True from this.1
  unfold perToken loadU32 loadU64
  refine .load64 (r.allow (l.data r.laid _ 8 (by rw [listed]; decide))) ?_
  generalize s.readU64 _ = offset
  split
  · exact .any trivial
  refine r.length m fun len e => .check fun fits => ?_
  simp only [Bool.and_eq_true, decide_eq_true_eq, UInt64.le_iff_toNat_le] at fits
  obtain ⟨long, fits⟩ := fits
  rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr long)] at fits
  change 60 ≤ _ at long
  change _ ≤ _ - 60 at fits
  have most := r.laid.bounds m
  have := r.fits m
  have all : Within input sizes sp (field mint offset) 60 := by
    have : (field mint offset).toNat = mint.toNat + 88 + offset.toNat := by
      place
    exact ⟨by omega, _, _, .data m, by omega, by omega⟩
  refine .load32 (r.allow (all.part 0 4)) <| .check fun _ => .load64 (r.allow (all.part _ 8)) <| .check fun _ => ?_
  refine .load64 (r.allow (?_ : Within input sizes sp _ 8)) <| .check fun _ => ?_
  · split
    · exact all.part _ 8
    · exact all.part _ 8
  dsimp only
  split
  · exact ⟨mulDiv64Ceil_inside, fun _ => trivial⟩
  · exact ⟨mulDiv64_inside, fun _ => trivial⟩

theorem scaleOf_inside {mint update : AccountView} (r : Ready input sizes sp s) (m : input.Has mint)
    (u : input.Has update) (full : sizes update = 134) : Inside input (scaleOf mint update) s := by
  suffices Safe input (scaleOf mint update) s fun _ _ => True from this.1
  unfold scaleOf
  refine r.length m fun len e => .check fun fits => ?_
  have fits := UInt64.le_iff_toNat_le.mp (of_decide_eq_true fits)
  have : 82 ≤ sizes mint := by rw [← e]; exact fits
  refine .load8 (r.allow (m.data r.laid _ 1 (Nat.le_trans (by decide) this))) <| ?_
  exact .load32 (r.allow (u.data r.laid _ 4 (by rw [full]; decide))) <| .check fun _ => .any trivial

end Vault
