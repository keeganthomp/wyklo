import Vault.Limits
import Vault.Proofs.Steps

/-!
# A stolen trading key can only lose so much

A trade can only finish by calling `charge`, which `Vault.Proofs.Trading` proves. This file is about what any run of
`charge` calls can do to a vault, whoever makes them and whatever they claim. It uses the function the program is
compiled from.

`stolen_key_loss_bounded` is the result: the loss is at most the cap, plus a cap for each day, plus the error in the
prices times the volume the limits allow.
-/

namespace Vault

open LeanSVM

/-! ## The arithmetic, on ordinary numbers -/

abbrev day : Nat := secondsPerDay.toNat

private theorem le_nat {a b : UInt64} : a ≤ b ↔ a.toNat ≤ b.toNat := UInt64.le_iff_toNat_le
private theorem sub_nat {a b : UInt64} (h : b.toNat ≤ a.toNat) : (a - b).toNat = a.toNat - b.toNat :=
  UInt64.toNat_sub_of_le _ _ (le_nat.mpr h)

theorem excess_nat (a b : UInt64) : (excess a b).toNat = a.toNat - b.toNat := by
  unfold excess
  split <;> rename_i h <;> rw [le_nat] at h
  · simp; omega
  · exact sub_nat (by omega)

/-- A refill adds at most a day's share of the cap for each second, even if the arithmetic were to overflow. -/
theorem refill_le (cap left seconds : UInt64) :
    day * (refill cap left seconds).toNat ≤ day * left.toNat + cap.toNat * seconds.toNat := by
  unfold refill
  split <;> rename_i h <;> rw [le_nat] at h
  · have := Nat.mul_le_mul_left cap.toNat h
    rw [Nat.mul_comm day]; exact Nat.le_trans this (Nat.le_add_left _ _)
  · have product : (cap * seconds).toNat ≤ cap.toNat * seconds.toNat := by rw [UInt64.toNat_mul]; exact Nat.mod_le _ _
    have share : day * ((cap * seconds) / secondsPerDay).toNat ≤ (cap * seconds).toNat := by
      rw [UInt64.toNat_div]; exact Nat.mul_div_le _ _
    have sum : (left + cap * seconds / secondsPerDay).toNat ≤ left.toNat + (cap * seconds / secondsPerDay).toNat := by
      rw [UInt64.toNat_add]; exact Nat.mod_le _ _
    have := Nat.mul_le_mul_left day sum
    rw [Nat.mul_add] at this
    dsimp only
    split
    · rename_i g; have := Nat.mul_le_mul_left day (le_nat.mp g); omega
    · omega

theorem refill_le_cap (cap left seconds : UInt64) : (refill cap left seconds).toNat ≤ cap.toNat := by
  unfold refill
  split
  · exact Nat.le_refl _
  · dsimp only; split <;> rename_i g <;> rw [le_nat] at g <;> omega

/-! ## One charge, on the vault's memory -/

/-- The limits as the vault stores them. -/
structure Ledger where
  lossCap : Nat
  volumeCap : Nat
  lossLeft : Nat
  volumeLeft : Nat
  refilledAt : Nat

def ledger (vault : AccountView) (s : SvmState) : Ledger where
  lossCap := (s.readU64 (vault + (88 + Field.lossCap))).toNat
  volumeCap := (s.readU64 (vault + (88 + Field.volumeCap))).toNat
  lossLeft := (s.readU64 (vault + (88 + Field.lossLeft))).toNat
  volumeLeft := (s.readU64 (vault + (88 + Field.volumeLeft))).toNat
  refilledAt := (s.readU64 (vault + (88 + Field.refilledAt))).toNat

/-- What a charge that went through did to the ledger. -/
structure Charged (before after : Ledger) (valueIn valueOut : Nat) : Prop where
  loss : day * (after.lossLeft + (valueIn - valueOut)) ≤
    day * before.lossLeft + before.lossCap * (after.refilledAt - before.refilledAt)
  volume : day * (after.volumeLeft + valueIn) ≤
    day * before.volumeLeft + before.volumeCap * (after.refilledAt - before.refilledAt)
  time : before.refilledAt ≤ after.refilledAt
  lossCap : after.lossCap = before.lossCap
  volumeCap : after.volumeCap = before.volumeCap

theorem charge_ok {vault : AccountView} {now valueIn valueOut : UInt64} {s s' : SvmState} {u : Unit}
    (hm : InMemory vault) (h : charge vault now valueIn valueOut s = .ok u s') :
    Charged (ledger vault s) (ledger vault s') valueIn.toNat valueOut.toNat := by
  unfold charge AccountView.readDataU64 AccountView.writeDataU64 at h
  simp only [ABI.accDataOffset] at h
  iterate 5
    step e h; cases e
  step e h; obtain ⟨hl, rfl⟩ := require_ok e
  step e h; obtain ⟨hv, rfl⟩ := require_ok e
  iterate 2
    step e h; cases e
  cases h
  have hl := le_nat.mp (of_decide_eq_true hl)
  have hv := le_nat.mp (of_decide_eq_true hv)
  generalize hlast : s.readU64 (vault + (88 + Field.refilledAt)) = last at *
  have seconds := excess_nat now last
  have time : (last + excess now last).toNat = last.toNat + (excess now last).toNat := by
    rw [UInt64.toNat_add, Nat.mod_eq_of_lt]; have := now.toNat_lt; have := last.toNat_lt; omega
  have rl := refill_le (s.readU64 (vault + (88 + Field.lossCap))) (s.readU64 (vault + (88 + Field.lossLeft)))
    (excess now last)
  have rv := refill_le (s.readU64 (vault + (88 + Field.volumeCap))) (s.readU64 (vault + (88 + Field.volumeLeft)))
    (excess now last)
  unfold InMemory at hm
  constructor <;>
    simp (disch := apart) only [ledger, SvmState.readU64_writeU64_disjoint, SvmState.readU64_writeU64_same, hlast, time,
      Nat.add_sub_cancel_left]
  · rw [sub_nat hl, ← excess_nat valueIn valueOut, Nat.sub_add_cancel hl]; exact rl
  · rw [sub_nat hv, Nat.sub_add_cancel hv]; exact rv
  · omega

/-! ## Any number of trades -/

/-- A trade as the program saw it: the value that left the vault and the value that came back. -/
structure Seen where
  valueIn : UInt64
  valueOut : UInt64

def total (f : Seen → Nat) (trades : List Seen) : Nat := (trades.map f).sum

/-- The limits go from `a` to `c` through these trades, in this order. Nothing else can happen to them while the owner
stays away: `account_ok` proves that every run of the program leaves them alone but for a trade, which charges them. -/
inductive Trades : Ledger → List Seen → Ledger → Prop
  | none {a} : Trades a [] a
  | next {a b c} {t : Seen} {ts : List Seen} :
      Charged a b t.valueIn.toNat t.valueOut.toNat → Trades b ts c → Trades a (t :: ts) c

theorem Trades.spent {a c : Ledger} {ts : List Seen} (h : Trades a ts c) :
    a.refilledAt ≤ c.refilledAt ∧
    day * (c.lossLeft + total (fun t => t.valueIn.toNat - t.valueOut.toNat) ts) ≤
      day * a.lossLeft + a.lossCap * (c.refilledAt - a.refilledAt) ∧
    day * (c.volumeLeft + total (·.valueIn.toNat) ts) ≤
      day * a.volumeLeft + a.volumeCap * (c.refilledAt - a.refilledAt) := by
  induction h with
  | none => simp [total]
  | @next a b c t ts charged _ ih =>
    obtain ⟨time, loss, volume⟩ := ih
    rw [charged.lossCap] at loss
    rw [charged.volumeCap] at volume
    have split_time : c.refilledAt - a.refilledAt = (b.refilledAt - a.refilledAt) + (c.refilledAt - b.refilledAt) := by
      have := charged.time; omega
    have cl := charged.loss
    have cv := charged.volume
    simp only [total, List.map_cons, List.sum_cons, Nat.mul_add] at loss volume cl cv ⊢
    rw [split_time, Nat.mul_add, Nat.mul_add]
    refine ⟨Nat.le_trans charged.time time, ?_, ?_⟩ <;> omega

/-- **The limit.** Start from an approval, which fills both allowances. Let `lost t` be what trade `t` really
cost, and suppose the prices the vault read were off by at most `eps` basis points of the value traded. Then
whatever the trades were, they cost no more than a cap on the first day and a cap for each day after it, pro rata. -/
theorem stolen_key_loss_bounded {limits after : Ledger} {ts : List Seen} (eps : Nat) (lost : Seen → Nat)
    (h : Trades limits ts after)
    (full : limits.lossLeft = limits.lossCap ∧ limits.volumeLeft = limits.volumeCap)
    (prices : ∀ t ∈ ts, 10000 * lost t ≤
      10000 * (t.valueIn.toNat - t.valueOut.toNat) + eps * t.valueIn.toNat) :
    let seconds := after.refilledAt - limits.refilledAt
    day * (10000 * total lost ts) ≤ (day + seconds) * (10000 * limits.lossCap + eps * limits.volumeCap) := by
  obtain ⟨-, loss, volume⟩ := h.spent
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
  dsimp only
  generalize after.refilledAt - limits.refilledAt = seconds at *
  generalize total (fun t => t.valueIn.toNat - t.valueOut.toNat) ts = l at *
  generalize total (·.valueIn.toNat) ts = v at *
  have loss : day * l ≤ (day + seconds) * limits.lossCap := by
    rw [Nat.add_mul, Nat.mul_comm seconds]; rw [Nat.mul_add] at loss; omega
  have volume : day * v ≤ (day + seconds) * limits.volumeCap := by
    rw [Nat.add_mul, Nat.mul_comm seconds]; rw [Nat.mul_add] at volume; omega
  calc day * (10000 * total lost ts) ≤ day * (10000 * l + eps * v) := Nat.mul_le_mul_left _ sum
    _ = 10000 * (day * l) + eps * (day * v) := by rw [Nat.mul_add, Nat.mul_left_comm, Nat.mul_left_comm day eps]
    _ ≤ 10000 * ((day + seconds) * limits.lossCap) + eps * ((day + seconds) * limits.volumeCap) :=
        Nat.add_le_add (Nat.mul_le_mul_left _ loss) (Nat.mul_le_mul_left _ volume)
    _ = _ := by rw [Nat.mul_add, Nat.mul_left_comm, Nat.mul_left_comm eps]

end Vault
