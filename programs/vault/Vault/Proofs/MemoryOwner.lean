import Vault.Proofs.MemoryShared
import Vault.Proofs.Owner

/-!
# What the owner's instructions touch

Each stays inside memory, and changes nothing that Solana handed over but the accounts named here.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}
  {infos data : Ptr} {len : UInt64}

/-- How far down the stack goes once the entry point has made room to describe a call's accounts. -/
abbrev inner : Nat := 0x200000200

/-- An instruction starts: the accounts are found, there is a buffer to describe them for a call, and nothing that
Solana handed over has changed. -/
structure Begun (input : Input) (infos data : Ptr) (len : UInt64) (s : SvmState) : Prop where
  ready : Ready input (size input.start) inner s
  buffer : Buffer infos inner
  fresh : Same Handed input.start s
  within : ∀ sizes sp, Within input sizes sp data (len.toNat + 32)
  handed : Covers Handed data (len.toNat + 32)
  after : ∀ {acc}, input.Has acc → acc.toNat + 88 + input.room acc ≤ data.toNat

theorem Begun.program (b : Begun input infos data len s) : Within input sizes sp (data + len) 32 :=
  (b.within _ _).part len 32 (Nat.le_refl _)
theorem Begun.programHanded (b : Begun input infos data len s) : Covers Handed (data + len) 32 :=
  b.handed.part len 32 (by decide) (Nat.le_refl _)

/-- `x` is something Solana handed over that is not in these accounts, from their owner to the end of the room after
their data. Their addresses and permissions never change. -/
def Beyond (input : Input) (accounts : List AccountView) (x : UInt64) : Prop :=
  Handed x ∧ ∀ acc ∈ accounts, x.toNat < acc.toNat + 40 ∨ acc.toNat + 88 + input.room acc ≤ x.toNat

/-- Writing to an account's owner, SOL, length or data. -/
theorem Wrote.beyond {s' : SvmState} {acc : AccountView} {accounts : List AccountView} (w : Wrote p n s s')
    (here : acc ∈ accounts) (low : acc.toNat + 40 ≤ p.toNat) (high : p.toNat + n ≤ acc.toNat + 88 + input.room acc) :
    Same (Beyond input accounts) s s' :=
  w.toSame.sub fun x ⟨_, h⟩ => by have := h acc here; unfold Outside; omega

section
variable {acc : AccountView} (r : Ready input sizes sp s) (has : input.Has acc)
include r has

theorem Ready.putData64 (k : UInt64) {v : UInt64} (h : k.toNat + 8 ≤ sizes acc)
    (small : k.toNat + 8 ≤ 2 ^ 32 := by decide) :
    Safe input (acc.writeDataU64 k v) s fun _ s' => Ready input sizes sp s' ∧ Same (Beyond input [acc]) s s' := by
  have b := r.laid.bounds has; have := r.fits has
  refine (r.store64 (has.freeData r.laid k 8 h small)).imp fun _ _ ⟨r, w⟩ =>
      ⟨r, w.beyond List.mem_cons_self ?_ ?_⟩ <;> place

theorem Ready.putData8 (k : UInt64) {v : UInt8} (h : k.toNat + 1 ≤ sizes acc)
    (small : k.toNat + 1 ≤ 2 ^ 32 := by decide) :
    Safe input (acc.writeDataU8 k v) s fun _ s' => Ready input sizes sp s' ∧ Same (Beyond input [acc]) s s' := by
  have b := r.laid.bounds has; have := r.fits has
  refine (r.store8 (has.freeData r.laid k 1 h small)).imp fun _ _ ⟨r, w⟩ =>
      ⟨r, w.beyond List.mem_cons_self ?_ ?_⟩ <;> place

theorem Ready.copyData (k : UInt64) (h : k.toNat + 32 ≤ sizes acc) (source : Within input sizes sp q 32)
    (small : k.toNat + 32 ≤ 2 ^ 32 := by decide) :
    Safe input (pubkeyCopy (field acc k) q) s fun _ s' => Ready input sizes sp s' ∧ Same (Beyond input [acc]) s s' := by
  have b := r.laid.bounds has; have := r.fits has
  refine (pubkeyCopy_safe r (has.freeField r.laid k 32 h small) source).imp fun _ _ ⟨r, w⟩ =>
    ⟨r, w.beyond List.mem_cons_self ?_ ?_⟩ <;> place

theorem Ready.setData (k : UInt64) {v : Key} (h : k.toNat + 32 ≤ sizes acc)
    (small : k.toNat + 32 ≤ 2 ^ 32 := by decide) :
    Safe input (writeKey (field acc k) v) s fun _ s' => Ready input sizes sp s' ∧ Same (Beyond input [acc]) s s' := by
  have b := r.laid.bounds has; have := r.fits has
  refine (writeKey_safe r (has.freeField r.laid k 32 h small)).imp fun _ _ ⟨r, w⟩ =>
    ⟨r, w.beyond List.mem_cons_self ?_ ?_⟩ <;> place
end

theorem Kept.beyond {accounts : List AccountView} {s' : SvmState} (h : Same Kept s s') :
    Same (Beyond input accounts) s s' :=
  (Kept.handed h).sub fun _ h => h.1

/-- From `s` to `s'` nothing that Solana handed over changed but `acc`, and no other program was asked for anything, but
for the System program to create `acc`, `size` bytes long, for `program`. -/
structure Settles (input : Input) (acc : AccountView) (size : UInt64) (program : Key) (s s' : SvmState) : Prop where
  mem : ∀ x, Beyond input [acc] x → s'.mem x = s.mem x
  calls : s'.cpiCalls = s.cpiCalls ∨ ∃ call, s'.cpiCalls = s.cpiCalls ++ [call] ∧
    Asks call zeroKey [(key input.start acc.keyPtr, true, true)] (creation size program)

theorem Settles.next {acc : AccountView} {size : UInt64} {program : Key} {s₁ s₂ : SvmState}
    (h : Settles input acc size program s s₁) (same : Same (Beyond input [acc]) s₁ s₂) :
        Settles input acc size program s s₂ :=
  ⟨fun x b => (same.mem x b).trans (h.mem x b), by rw [same.calls]; exact h.calls⟩

theorem Settles.asked {acc : AccountView} {size : UInt64} {programId : Ptr} {s₁ s' : SvmState}
    (a : Asked input (creating acc) 1 zeroKey (creation size (key s₁ programId)) s₁ s') (same : Same Handed s s₁)
    (h : Covers Handed programId 32) : Settles input acc size (key s programId) s s' := by
  refine ⟨fun x ⟨hx, clear⟩ => ?_, .inr ?_⟩
  · refine (a.kept x hx fun other w => ?_).trans (same.mem x hx)
    obtain ⟨_, _, rfl, _⟩ := w
    exact clear _ List.mem_cons_self
  · have made := a.made
    rwa [same.key h, same.calls] at made

/-- **Approving a key** changes nothing but the vault, and signs for nothing but creating it. -/
theorem approve_safe (g : Begun input infos data len s) (count : input.count = 4) (long : len = approveSize) :
    Safe input (approve inputStart infos data (data + len)) s fun _ s' =>
      Settles input (input.account 1) vaultSize (key s (data + len)) s s' := by
  obtain ⟨r, b, fresh, -, -, -⟩ := id g
  have at_ : ∀ {sizes sp} (k : UInt64) (n : Nat), k.toNat + n ≤ 58 → Within input sizes sp (data + k) n := fun k n h =>
    (g.within _ _).part k n (by rw [long]; exact Nat.le_trans h (by decide))
  unfold approve loadU8 loadU64
  refine r.account 0 0 (by omega) fun o => r.account 1 1 (by omega) fun v => r.account 2 2 (by omega) fun i => ?_
  refine .read requireDirectCall_reads (requireDirectCall_inside r fresh i g.program) fun _ _ => ?_
  refine r.compare (v.header r.laid _ 32) g.program fun same => ?_
  have none : Settles input (input.account 1) vaultSize (key s (data + len)) s s := ⟨fun _ _ => rfl, .inl rfl⟩
  split
  case' isTrue =>
    refine Safe.bind (signAsVault_safe r) fun _ s₁ ⟨r, w⟩ => ?_
    refine (create_safe r b v g.program g.programHanded).bind fun _ s₂ ⟨r, full, asked⟩ => ?_
    have none : Settles input (input.account 1) vaultSize (key s (data + len)) s s₂ :=
      .asked asked (w.handed (by decide)) g.programHanded
    refine (r.copyData v 0 (by rw [full]; decide) (o.header r.laid _ 32)).bind fun _ s₃ ⟨r, w⟩ => ?_
    have none := none.next w
    refine .load8 (r.allow (by rw [UInt64.add_assoc]; exact at_ _ 1 (by decide))) ?_
    refine (r.putData8 v 120 (by rw [full]; decide)).bind fun _ s₄ ⟨r, w⟩ => ?_
    have none := none.next w
  all_goals
    refine .read requireVault_reads (requireVault_inside r v o g.program (by decide)) fun _ signed => ?_
    have full : size _ (input.account 1) = 121 := (r.sizes v).symm.trans (congrArg UInt64.toNat signed.size)
    refine r.compare (at_ 1 32 (by decide)) (o.header r.laid _ 32) fun _ => .check fun _ => ?_
    refine (unixTime_safe r (by decide)).bind fun now s₅ ⟨r, w, _⟩ => ?_
    have none := none.next (Kept.beyond w)
    refine .load64 (r.allow (at_ _ 8 (by decide))) <| .check fun _ => .load64 (r.allow (at_ _ 8 (by decide))) ?_
    refine .load64 (r.allow (at_ _ 8 (by decide))) <| .check fun _ => ?_
    refine (r.copyData v _ (by rw [full]; decide) (at_ _ 32 (by decide))).bind fun _ _ ⟨r, w₁⟩ => ?_
    refine (r.putData64 v _ (by rw [full]; decide)).bind fun _ _ ⟨r, w₂⟩ => ?_
    refine (r.putData64 v _ (by rw [full]; decide)).bind fun _ _ ⟨r, w₃⟩ => ?_
    refine (r.putData64 v _ (by rw [full]; decide)).bind fun _ _ ⟨r, w₄⟩ => ?_
    refine (r.putData64 v _ (by rw [full]; decide)).bind fun _ _ ⟨r, w₅⟩ => ?_
    refine (r.putData64 v _ (by rw [full]; decide)).bind fun _ _ ⟨r, w₆⟩ => ?_
    refine (r.putData64 v _ (by rw [full]; decide)).imp fun _ _ ⟨r, w₇⟩ => ?_
    exact none.next (w₁.trans (w₂.trans (w₃.trans (w₄.trans (w₅.trans (w₆.trans w₇))))))

/-- **Turning trading off** changes nothing but the vault. -/
theorem revoke_safe (g : Begun input infos data len s) (count : input.count = 2) :
    Safe input (revoke inputStart (data + len)) s fun _ s' => Same (Beyond input [input.account 1]) s s' := by
  have r := g.ready
  unfold revoke
  refine r.account 0 0 (by omega) fun a => r.account 1 1 (by omega) fun v => r.length v fun len e => .check fun full =>
      ?_
  have full : size input.start (input.account 1) = 121 := by rw [← e, beq_iff_eq.mp full]; rfl
  refine r.compare (a.header r.laid _ 32) (v.field r.laid _ 32 (by rw [full]; decide)) fun owner => ?_
  refine .read requireVault_reads (requireVault_inside r v a g.program (by cases owner <;> decide)) fun _ _ => ?_
  exact (r.setData v 32 (by rw [full]; decide)).imp fun _ _ h => h.2

/-- Writing to an account's header, whatever else has changed. -/
theorem putHeader {acc : AccountView} {accounts : List AccountView} {v : UInt64} (laid : input.Laid)
    (has : input.Has acc)
    (here : acc ∈ accounts) (k : UInt64) (low : 40 ≤ k.toNat := by decide) (high : k.toNat + 8 ≤ 88 := by decide) :
    Safe input (rawStoreU64 (acc + k) v) s fun _ s' => Same (Beyond input accounts) s s' := by
  have b := laid.bounds has
  have at_ : (acc + k).toNat = acc.toNat + k.toNat := add_nat (by omega)
  refine ⟨.store64 (has.header laid k 8 high), fun h => ?_⟩
  cases h
  exact (Wrote.store64 (by omega)).beyond here (by omega) (by omega)

/-- **Closing** changes nothing but the owner's account and the vault. -/
theorem close_safe (g : Begun input infos data len s) (count : input.count = 3) :
    Safe input (close inputStart (data + len)) s fun _ s' =>
      Same (Beyond input [input.account 0, input.account 1]) s s' := by
  have r := g.ready
  have laid := r.laid
  unfold close AccountView.setLamports AccountView.lamports storeU64 writeKey storeU64
  refine r.account 0 0 (by omega) fun o => r.account 1 1 (by omega) fun v => r.account 2 2 (by omega) fun i => ?_
  refine .read requireDirectCall_reads (requireDirectCall_inside r g.fresh i g.program) fun _ _ => ?_
  refine .read requireVault_reads (requireVault_inside r v o g.program (by decide)) fun _ _ => ?_
  refine .load64 (r.allow (o.header laid _ 8)) <| .load64 (r.allow (v.header laid _ 8)) ?_
  have first : input.account 0 ∈ [input.account 0, input.account 1] := List.mem_cons_self
  have second : input.account 1 ∈ [input.account 0, input.account 1] := List.mem_cons_of_mem _ List.mem_cons_self
  have owner : ∀ k : UInt64, (input.account 1).ownerPtr + k = input.account 1 + (40 + k) := fun k =>
      UInt64.add_assoc _ _ _
  simp only [owner]
  refine (putHeader laid o first _).bind fun _ _ a => (putHeader laid v second _).bind fun _ _ b => ?_
  refine (putHeader laid v second _).bind fun _ _ c => (putHeader laid v second _).bind fun _ _ d => ?_
  refine (putHeader laid v second _).bind fun _ _ e => (putHeader laid v second _).bind fun _ _ f => ?_
  exact (putHeader laid v second _).imp fun _ _ g => a.trans (b.trans (c.trans (d.trans (e.trans (f.trans g)))))

end Vault
