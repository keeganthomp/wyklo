import Vault.Instructions.Swap
import Vault.Instructions.TradingKey
import Vault.Instructions.Withdraw

/-!
# Who can do what

If an instruction succeeds, the right key signed it. And a trade that succeeds was charged to the limits as the
very last thing it did, so `Vault.Proofs.Limits` covers every way a trading key can move money.
-/

namespace Vault

open LeanSVM Kit

/-- The `i`th account in the table `indexAccounts` filled. -/
def accountAt (s : SvmState) (i : UInt64) : AccountView := s.readU64 (Heap.accounts + i * 8)

private theorem account_ok {i : UInt64} {a : AccountView} {s s' : SvmState} (h : account i s = .ok a s') :
    a = accountAt s i ∧ s' = s := by
  unfold account loadU64 at h
  simp only [rawLoadU64_apply, SvmStep.ok.injEq] at h
  exact ⟨h.1.symm, h.2.symm⟩

/-- `signer` signed the instruction and is the key `vault` stores at `offset`. -/
def SignedBy (s : SvmState) (vault signer : AccountView) (offset : UInt64) : Prop :=
  s.readU8 (signer + 1) ≠ 0 ∧ key s (signer + 8) = key s (vault + 88 + offset)

theorem requireVault_same {vault : AccountView} {programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : requireVault vault programId s = .ok u s') : s' = s := by
  unfold requireVault AccountView.dataLen AccountView.readDataU64 at h
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; have := (requireOwner_ok e).2; subst s₁
  obtain ⟨_, _, e, h⟩ := bind_ok h; simp only [rawLoadU64_apply, SvmStep.ok.injEq] at e; obtain ⟨-, rfl⟩ := e
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; have := (require_ok e).2; subst s₁
  obtain ⟨_, _, e, h⟩ := bind_ok h; simp only [rawLoadU64_apply, SvmStep.ok.injEq] at e; obtain ⟨-, rfl⟩ := e
  exact (require_ok h).2

theorem requireAuthority_ok {vault signer : AccountView} {offset : UInt64} {s s' : SvmState} {u : Unit}
    (h : requireAuthority vault signer offset s = .ok u s') : SignedBy s vault signer offset := by
  unfold requireAuthority at h
  obtain ⟨_, s₁, e, h⟩ := bind_ok h
  obtain ⟨signed, same⟩ := requireSigner_ok e; subst s₁
  exact ⟨signed, (requireKey_ok h).1⟩

/-- Accounts 0 and 1 are the signer and the vault, and the checks come first. -/
private theorem authorized {offset : UInt64} {programId : Ptr} {rest : AccountView → AccountView → SolanaM Unit}
    {s s' : SvmState} {u : Unit}
    (h : (do
      let signer ← account 0
      let vault ← account 1
      requireVault vault programId
      requireAuthority vault signer offset
      rest signer vault) s = .ok u s') :
    SignedBy s (accountAt s 1) (accountAt s 0) offset := by
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; obtain ⟨rfl, same⟩ := account_ok e; subst s₁
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; obtain ⟨rfl, same⟩ := account_ok e; subst s₁
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; have := requireVault_same e; subst s₁
  obtain ⟨_, _, e, -⟩ := bind_ok h
  exact requireAuthority_ok e

theorem swap_authorized {data dataLen count programId : UInt64} {s s' : SvmState} {u : Unit}
    (h : swap data dataLen count programId s = .ok u s') :
    SignedBy s (accountAt s 1) (accountAt s 0) Field.tradingKey := authorized h

theorem withdraw_authorized {data programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : withdraw data programId s = .ok u s') :
    SignedBy s (accountAt s 1) (accountAt s 0) Field.owner := authorized h

theorem withdrawSol_authorized {data programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : withdrawSol data programId s = .ok u s') :
    SignedBy s (accountAt s 1) (accountAt s 0) Field.owner := authorized h

theorem approveTradingKey_authorized {data programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : approveTradingKey data programId s = .ok u s') :
    SignedBy s (accountAt s 1) (accountAt s 0) Field.owner := authorized h

-- Otherwise Lean looks inside `charge` for the steps before it.
attribute [local irreducible] charge

/-- A program that ends in `charge`, however it gets there. -/
private def EndsInCharge (vault : AccountView) (m : SolanaM Unit) : Prop :=
  ∀ s s' u, m s = .ok u s' → ∃ now valueIn valueOut s₁, charge vault now valueIn valueOut s₁ = .ok () s'

private theorem EndsInCharge.bind {α : Type} {vault : AccountView} {m : SolanaM α} {f : α → SolanaM Unit}
    (h : ∀ a, EndsInCharge vault (f a)) : EndsInCharge vault (m >>= f) := fun _ _ _ e =>
  have ⟨a, s₁, _, e⟩ := bind_ok e
  h a s₁ _ _ e

private theorem EndsInCharge.charge {vault : AccountView} {now valueIn valueOut : UInt64} :
    EndsInCharge vault (charge vault now valueIn valueOut) := fun s _ _ e => ⟨now, valueIn, valueOut, s, e⟩

/-- No trade gets past the limits. -/
theorem swap_charged {data dataLen count programId : UInt64} {s s' : SvmState} {u : Unit}
    (h : swap data dataLen count programId s = .ok u s') :
    ∃ now valueIn valueOut s₁, charge (accountAt s 1) now valueIn valueOut s₁ = .ok () s' := by
  unfold swap at h
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; have same := (account_ok e).2; subst s₁
  obtain ⟨_, s₁, e, h⟩ := bind_ok h; obtain ⟨rfl, same⟩ := account_ok e; subst s₁
  refine (?_ : EndsInCharge _ _) _ _ _ h
  repeat first
    | refine EndsInCharge.bind fun _ => ?_
    | split
    | exact EndsInCharge.charge

end Vault
