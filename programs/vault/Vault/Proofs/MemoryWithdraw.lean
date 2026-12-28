import Vault.Proofs.MemoryOwner

/-! # What a withdrawal touches, and what the vault signs for it -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}
  {infos data : Ptr} {len : UInt64}

/-- The token program's instruction to send `amount` of a token with this many decimals. -/
def transferring (amount : UInt64) (decimals : UInt8) : List UInt8 :=
    [TokenTag.transferChecked] ++ littleEndian amount ++ [decimals]

/-- The accounts of closing the source: its SOL goes to the owner, and the vault signs. -/
def emptied (input : Input) : Passing
  | 0 => ⟨input.account 3, 1, 0⟩
  | 1 => ⟨input.account 0, 1, 0⟩
  | _ => ⟨input.account 1, 0, 1⟩

/-- A withdrawal of `asked` was this: the token program, `account 6`, was asked to send no more than that and no more
than there is, from the source to the destination. If `everything` was asked for, it was then asked to close the source.
-/
structure Withdrew (input : Input) (asked : UInt64) (s s' : SvmState) : Prop where
  steps : ∃ s₁, Asked input (sent input) (input.count - 3) (key input.start (input.account 6).keyPtr)
      (transferring (min asked (s.readU64 (field (input.account 3) TokenField.amount)))
        (s.readU8 (field (input.account 4) TokenField.mintDecimals))) s s₁ ∧
    (asked ≠ everything ∧ s' = s₁ ∨
      asked = everything ∧ Asked input (emptied input) 3 (key input.start
          (input.account 6).keyPtr) [TokenTag.closeAccount] s₁ s')

theorem withdraw_safe {count : UInt64} (g : Begun input infos data len s) (all : count.toNat = input.count)
    (enough : 7 ≤ input.count) (long : len = withdrawSize) :
    Safe input (withdraw inputStart infos data (data + len) count) s fun _ s' =>
        Withdrew input (s.readU64 (data + 1)) s s' := by
  obtain ⟨r, b, fresh, -, -, -⟩ := id g
  have at_ : ∀ {sizes sp} (k : UInt64) (n : Nat), k.toNat + n ≤ 10 → Within input sizes sp (data + k) n := fun k n h =>
    (g.within _ _).part k n (by rw [long]; exact Nat.le_trans h (by decide))
  unfold withdraw loadU64 storeU8 storeU64
  refine r.account 0 0 (by omega) fun o => r.account 1 1 (by omega) fun v => r.account 2 2 (by omega) fun i => ?_
  refine .read requireDirectCall_reads (requireDirectCall_inside r fresh i g.program) fun _ _ => ?_
  refine .read isSigner_reads (isSigner_inside r o) fun _ _ => .check fun _ => ?_
  refine r.account 3 3 (by omega) fun src => r.account 4 4 (by omega) fun m => ?_
  refine r.account 5 5 (by omega) fun dst => r.account 6 6 (by omega) fun t => ?_
  refine .read isTokenProgram_reads (isTokenProgram_inside (r.allow (t.header r.laid _ 32))) fun _ _ => .check fun _ =>
      ?_
  refine r.length src fun _ e => .check fun full => ?_
  have srcFull := UInt64.le_iff_toNat_le.mp (of_decide_eq_true full); rw [e] at srcFull; clear e full
  refine r.length m fun _ e => .check fun full => ?_
  have mFull := UInt64.le_iff_toNat_le.mp (of_decide_eq_true full); rw [e] at mFull; clear e full
  refine r.length dst fun _ e => .check fun full => ?_
  have dstFull := UInt64.le_iff_toNat_le.mp (of_decide_eq_true full); rw [e] at dstFull; clear e full
  refine r.compare (dst.field r.laid _ 32 (Nat.le_trans (by decide) dstFull)) (o.header r.laid _ 32) fun _ =>
      .check fun _ => ?_
  refine .load64 (r.allow (at_ 1 8 (by decide))) ?_
  refine .load64 (r.allow (src.data r.laid _ 8 (Nat.le_trans (by decide) srcFull))) ?_
  rw [offset_field (acc := input.account 3)]
  refine Safe.bind (signAsVault_safe r) fun _ s₁ ⟨r₁, w⟩ => ?_
  have signed := w.handed (by rw [seeds_nat]; decide)
  refine (r₁.empty.more 0 1 (r₁.puts8 (free_data 0 1))).bind fun _ _ f => ?_
  refine (f.more 1 8 (f.ready.puts64 (free_data 1 8))).bind fun _ s₂ f => ?_
  refine .load8 (f.ready.allow (m.data r.laid _ 1 (Nat.le_trans (by decide) mFull))) ?_
  rw [offset_field (acc := input.account 4)]
  have same := signed.trans (f.kept.sub data_handed)
  rw [show s₂.readU8 (field (input.account 4) TokenField.mintDecimals) = _ from
    same.readU8 (field_handed r.laid m TokenField.mintDecimals 1)]
  refine (f.more 9 1 (f.ready.puts8 (free_data 9 1))).bind fun _ s₃ f => ?_
  have same := signed.trans (f.kept.sub data_handed)
  refine (f.ready.describe.pass (pass := sent input) b src).bind fun _ _ d => ?_
  refine (d.pass b m).bind fun _ _ d => (d.pass b dst).bind fun _ _ d => (d.pass b v).bind fun _ s₄ d => ?_
  have same := same.trans (Kept.handed d.kept)
  refine (header_safe d.ready).bind fun _ s₅ ⟨r₅, w, header⟩ => ?_
  have same := same.trans (w.handed (by rw [header_nat]; decide))
  have tok : Covers Kept (input.account 6).keyPtr 32 := (keys_handed r.laid t).sub fun x h => .inr h
  refine (transfer_safe (i := withdrawAccounts) r₅ b all (Nat.le_refl 7) (by rw [all]; exact enough) header
    (d.described.header b (by decide) d.ready r₅ w) tok (data_kept 10 (by decide) (by decide))).bind fun _ s₆ ⟨r₆, c⟩ =>
        ?_
  have first := c.asked r.laid b same
  rw [r₅.keys t] at first
  have said : memReadBytes s₅.mem dataAt 10 = _ := (bytes_same w.mem
      (header_covers (data_kept 10 (by decide) (by decide))
    (.inr (by rw [data_nat]; decide)))).trans <| (bytes_same d.kept.mem
        (data_kept 10 (by decide) (by decide))).trans f.holds
  rw [show (10 : UInt64).toNat = 10 from rfl, said] at first
  split
  case isFalse other => exact .any ⟨s₆, first, .inl ⟨by simpa using other, rfl⟩⟩
  case isTrue whole =>
    have closing := beq_iff_eq.mp whole
    refine (r₆.empty.more 0 1 (r₆.puts8 (free_data 0 1))).bind fun _ _ f => ?_
    refine (f.ready.describe.pass (pass := emptied input) b src).bind fun _ _ d => ?_
    refine (d.pass b o).bind fun _ _ d => (d.pass b v).bind fun _ s₇ d => ?_
    have said := (bytes_same d.kept.mem (data_kept 1 (by decide) (by decide))).trans f.holds
    refine (call_safe d.ready b (n := 3) (by decide) rfl d.described ?_ ?_).imp fun _ s' ⟨_, c⟩ => ?_
    · exact header_covers tok (.inr (Nat.le_trans (by decide) (keys_handed r.laid t |>.2 _ (Nat.le_refl _) (by omega))))
    · exact header_covers (data_kept 1 (by decide) (by decide)) (.inr (by rw [data_nat]; decide))
    have second := c.asked r.laid b ((f.kept.sub data_handed).trans (Kept.handed d.kept))
    rw [d.ready.keys t, show (1 : UInt64).toNat = 1 from rfl, said] at second
    exact ⟨s₆, first, .inr ⟨closing, second⟩⟩

end Vault
