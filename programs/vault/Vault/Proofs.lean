import Vault.Proofs.Authority
import Vault.Proofs.Limits
import Vault.Proofs.Price

/-! # Everything proven about the vault. README.md says what that does and does not cover. -/

open Lean Elab Command in
/-- Fail the build if a theorem rests on anything but Lean's own standard axioms. -/
elab "proven" names:ident+ : command => do
  for name in names do
    let theorem_ ← liftCoreM (realizeGlobalConstNoOverloadWithInfo name)
    let extra := (← liftCoreM (collectAxioms theorem_)).filter (![``propext, ``Quot.sound, ``Classical.choice].contains ·)
    unless extra.isEmpty do throwErrorAt name "{name} assumes {extra.toList}"

namespace Vault

proven
  stolen_key_loss_bounded
  swap_charged
  swap_authorized
  withdraw_authorized
  withdrawSol_authorized
  approveTradingKey_authorized
  solValueHigh_covers
  solValueLow_covers

end Vault
