import Vault.Limits

/-!
# A stolen trading key can only lose so much

The program can only finish a trade by calling `charge` (see `Vault.Proofs.Swap`). This file is about what any
run of `charge` calls can do to a vault, whoever makes them and whatever they claim, using the function the
program is compiled from.

`stolen_key_loss_bounded` is the result: the loss is at most the cap, plus its refill, plus the error in the
prices times the volume the limits allow.
-/

namespace Vault

open LeanSVM Kit

/-! ## The arithmetic, on ordinary numbers -/

theorem elapsed_le (last now : UInt64) : (elapsed last now).toNat ≤ now.toNat - last.toNat := by
  unfold elapsed
  split
  · simp
  · rename_i h
    have h := UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp h)
    have e := sub_toNat (Nat.le_of_lt h)
    split
    · omega
    · rename_i g
      have g := UInt64.le_iff_toNat_le.mp (UInt64.not_lt.mp g)
      omega

/-- A refill adds at most `rate * dt`, even if that product were to overflow. -/
theorem refill_le (cap left rate dt : UInt64) :
    (refill cap left rate dt).toNat ≤ left.toNat + rate.toNat * dt.toNat := by
  have wrapped : (rate * dt).toNat ≤ rate.toNat * dt.toNat := by
    rw [UInt64.toNat_mul]; exact Nat.mod_le _ _
  unfold refill
  split
  · rename_i h; have := UInt64.le_iff_toNat_le.mp h; omega
  · rename_i h
    have h := UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp h)
    have e := sub_toNat (Nat.le_of_lt h)
    split
    · rename_i g; have g := UInt64.le_iff_toNat_le.mp g; omega
    · rename_i g
      have g := UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp g)
      rw [add_toNat (by have := cap.toNat_lt; omega)]; omega

theorem refill_le_cap (cap left rate dt : UInt64) : (refill cap left rate dt).toNat ≤ cap.toNat := by
  unfold refill
  split
  · exact Nat.le_refl _
  · rename_i h
    have h := UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp h)
    have e := sub_toNat (Nat.le_of_lt h)
    split
    · exact Nat.le_refl _
    · rename_i g
      have g := UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp g)
      rw [add_toNat (by have := cap.toNat_lt; omega)]; omega

theorem shortfall_toNat (valueIn valueOut : UInt64) :
    (shortfall valueIn valueOut).toNat = valueIn.toNat - valueOut.toNat := by
  unfold shortfall
  split
  · rename_i h; have := UInt64.le_iff_toNat_le.mp h; simp; omega
  · rename_i h
    exact sub_toNat (Nat.le_of_lt (UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp h)))

/-! ## One charge, on the vault's memory -/

/-- The limits as the vault stores them. -/
structure Ledger where
  lossCap : Nat
  lossPerSecond : Nat
  volumeCap : Nat
  volumePerSecond : Nat
  lossLeft : Nat
  volumeLeft : Nat
  refilledAt : Nat

def ledger (vault : AccountView) (s : SvmState) : Ledger where
  lossCap := (s.readU64 (vault + (88 + Field.lossCap))).toNat
  lossPerSecond := (s.readU64 (vault + (88 + Field.lossPerSecond))).toNat
  volumeCap := (s.readU64 (vault + (88 + Field.volumeCap))).toNat
  volumePerSecond := (s.readU64 (vault + (88 + Field.volumePerSecond))).toNat
  lossLeft := (s.readU64 (vault + (88 + Field.lossLeft))).toNat
  volumeLeft := (s.readU64 (vault + (88 + Field.volumeLeft))).toNat
  refilledAt := (s.readU64 (vault + (88 + Field.refilledAt))).toNat

/-- The vault's data does not run past the end of memory. True of every account Solana passes in. -/
def InMemory (vault : AccountView) : Prop := vault.toNat + 1000 < 2 ^ 64

/-- What a charge that went through did to the ledger. -/
structure Charged (before after : Ledger) (valueIn valueOut : Nat) : Prop where
  loss : after.lossLeft + (valueIn - valueOut) ≤
    before.lossLeft + before.lossPerSecond * (after.refilledAt - before.refilledAt)
  volume : after.volumeLeft + valueIn ≤
    before.volumeLeft + before.volumePerSecond * (after.refilledAt - before.refilledAt)
  time : before.refilledAt ≤ after.refilledAt
  lossCap : after.lossCap = before.lossCap
  lossPerSecond : after.lossPerSecond = before.lossPerSecond
  volumeCap : after.volumeCap = before.volumeCap
  volumePerSecond : after.volumePerSecond = before.volumePerSecond

private theorem read_other {vault a b v : UInt64} {s : SvmState} (hm : InMemory vault) (ha : a.toNat < 400)
    (hb : b.toNat < 400) (h : a.toNat + 8 ≤ b.toNat ∨ b.toNat + 8 ≤ a.toNat) :
    (s.writeU64 (vault + (88 + a)) v).readU64 (vault + (88 + b)) = s.readU64 (vault + (88 + b)) := by
  unfold InMemory at hm
  apply readU64_writeU64_disjoint <;>
    simp only [UInt64.le_iff_toNat_le, UInt64.toNat_add, UInt64.reduceToNat] <;> omega

theorem charge_ok {vault : AccountView} {now valueIn valueOut : UInt64} {s s' : SvmState} {u : Unit}
    (hm : InMemory vault) (h : charge vault now valueIn valueOut s = .ok u s') :
    Charged (ledger vault s) (ledger vault s') valueIn.toNat valueOut.toNat := by
  unfold charge AccountView.readDataU64 AccountView.writeDataU64 at h
  simp only [ABI.accDataOffset] at h
  generalize hlast : s.readU64 (vault + (88 + Field.refilledAt)) = last at h
  obtain ⟨_, _, e, h⟩ := bind_ok h; simp only [rawLoadU64_apply, SvmStep.ok.injEq] at e; obtain ⟨rfl, rfl⟩ := e
  rw [hlast] at h
  iterate 6
    obtain ⟨_, _, e, h⟩ := bind_ok h
    simp only [rawLoadU64_apply, SvmStep.ok.injEq] at e; obtain ⟨rfl, rfl⟩ := e
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; obtain ⟨hl, same⟩ := require_ok e; subst s₁
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; obtain ⟨hv, same⟩ := require_ok e; subst s₁
  obtain ⟨_, _, e, h⟩ := bind_ok h; simp only [rawStoreU64, SvmStep.ok.injEq] at e; obtain ⟨-, rfl⟩ := e
  obtain ⟨_, _, e, h⟩ := bind_ok h; simp only [rawStoreU64, SvmStep.ok.injEq] at e; obtain ⟨-, rfl⟩ := e
  simp only [rawStoreU64, SvmStep.ok.injEq] at h; obtain ⟨-, rfl⟩ := h
  have hl := UInt64.le_iff_toNat_le.mp (of_decide_eq_true hl)
  have hv := UInt64.le_iff_toNat_le.mp (of_decide_eq_true hv)
  rw [shortfall_toNat] at hl
  have dt := elapsed_le last now
  have time : (if now ≤ last then last else now).toNat - last.toNat = now.toNat - last.toNat ∧
      last.toNat ≤ (if now ≤ last then last else now).toNat := by
    split
    · rename_i g; have := UInt64.le_iff_toNat_le.mp g; omega
    · rename_i g; have := UInt64.lt_iff_toNat_lt.mp (UInt64.not_le.mp g); omega
  have rl := refill_le (s.readU64 (vault + (88 + Field.lossCap))) (s.readU64 (vault + (88 + Field.lossLeft)))
    (s.readU64 (vault + (88 + Field.lossPerSecond))) (elapsed last now)
  have rv := refill_le (s.readU64 (vault + (88 + Field.volumeCap))) (s.readU64 (vault + (88 + Field.volumeLeft)))
    (s.readU64 (vault + (88 + Field.volumePerSecond))) (elapsed last now)
  have ml := Nat.mul_le_mul_left (s.readU64 (vault + (88 + Field.lossPerSecond))).toNat dt
  have mv := Nat.mul_le_mul_left (s.readU64 (vault + (88 + Field.volumePerSecond))).toNat dt
  constructor <;> simp (disch := first | assumption | decide) only [ledger, read_other, readU64_writeU64_same, hlast]
  · rw [time.1, sub_toNat (by rw [shortfall_toNat]; exact hl), shortfall_toNat]; omega
  · rw [time.1, sub_toNat hv]; omega
  · exact time.2

/-! ## Any number of trades -/

/-- A trade as the program saw it: the value that left the vault and the value that came back. -/
structure Seen where
  valueIn : UInt64
  valueOut : UInt64

def total (f : Seen → Nat) (trades : List Seen) : Nat := (trades.map f).sum

/-- The vault goes from `s` to `s'` through these trades, in this order. Anything else may happen in between
as long as it leaves the limits alone, which only an approval by the owner changes. -/
inductive Trades (vault : AccountView) : SvmState → List Seen → SvmState → Prop
  | none {s s'} : ledger vault s' = ledger vault s → Trades vault s [] s'
  | next {s s₁ s₂ s'} {now : UInt64} {t : Seen} {ts : List Seen} :
      ledger vault s₁ = ledger vault s → charge vault now t.valueIn t.valueOut s₁ = .ok () s₂ →
      Trades vault s₂ ts s' → Trades vault s (t :: ts) s'

theorem Trades.spent {vault : AccountView} {s s' : SvmState} {ts : List Seen} (hm : InMemory vault)
    (h : Trades vault s ts s') :
    let a := ledger vault s; let b := ledger vault s'
    a.refilledAt ≤ b.refilledAt ∧
    b.lossLeft + total (fun t => t.valueIn.toNat - t.valueOut.toNat) ts ≤
      a.lossLeft + a.lossPerSecond * (b.refilledAt - a.refilledAt) ∧
    b.volumeLeft + total (·.valueIn.toNat) ts ≤
      a.volumeLeft + a.volumePerSecond * (b.refilledAt - a.refilledAt) := by
  induction h with
  | none e => simp [e, total]
  | @next s s₁ s₂ s' now t ts e c _ ih =>
    have c := charge_ok hm c
    rw [e] at c
    obtain ⟨time, loss, volume⟩ := ih
    rw [c.lossPerSecond] at loss
    rw [c.volumePerSecond] at volume
    have split_time : (ledger vault s').refilledAt - (ledger vault s).refilledAt =
        ((ledger vault s₂).refilledAt - (ledger vault s).refilledAt) +
        ((ledger vault s').refilledAt - (ledger vault s₂).refilledAt) := by have := c.time; omega
    have cl := c.loss
    have cv := c.volume
    simp only [total, List.map_cons, List.sum_cons] at loss volume ⊢
    rw [split_time, Nat.mul_add, Nat.mul_add]
    refine ⟨Nat.le_trans c.time time, ?_, ?_⟩ <;> omega

/-- **The limit.** Start from an approval, which fills both allowances. Let `lost t` be what trade `t` really
cost, and suppose the prices the vault read were off by at most `eps` basis points of the value traded. Then
whatever the trades were, they cost no more than this. -/
theorem stolen_key_loss_bounded {vault : AccountView} {s s' : SvmState} {ts : List Seen} (eps : Nat)
    (lost : Seen → Nat) (hm : InMemory vault) (h : Trades vault s ts s')
    (full : (ledger vault s).lossLeft = (ledger vault s).lossCap ∧
      (ledger vault s).volumeLeft = (ledger vault s).volumeCap)
    (prices : ∀ t ∈ ts, 10000 * lost t ≤
      10000 * (t.valueIn.toNat - t.valueOut.toNat) + eps * t.valueIn.toNat) :
    let limits := ledger vault s
    let seconds := (ledger vault s').refilledAt - limits.refilledAt
    10000 * total lost ts ≤
      10000 * (limits.lossCap + limits.lossPerSecond * seconds) +
      eps * (limits.volumeCap + limits.volumePerSecond * seconds) := by
  obtain ⟨-, loss, volume⟩ := h.spent hm
  rw [full.1] at loss
  rw [full.2] at volume
  have sum : 10000 * total lost ts ≤ 10000 * total (fun t => t.valueIn.toNat - t.valueOut.toNat) ts +
      eps * total (·.valueIn.toNat) ts := by
    clear h loss volume
    induction ts with
    | nil => simp [total]
    | cons t ts ih =>
      have := prices t (by simp)
      have := ih fun u hu => prices u (by simp [hu])
      simp only [total, List.map_cons, List.sum_cons, Nat.mul_add] at *
      omega
  have hv := Nat.mul_le_mul_left eps (Nat.le_trans (Nat.le_add_left _ _) volume)
  dsimp only
  omega

end Vault
