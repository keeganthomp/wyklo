import Lean
import Vault.Proofs.Accounts
import Vault.Proofs.Owner
import Vault.Proofs.Trading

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
  entrypoint_ok
  entrypoint_safe
  account_ok
  Unattended.trades
  laid_example
  guarded_example
  approve_ok
  revoke_ok
  withdraw_ok
  close_ok
  list_ok
  swap_ok
  charge_ok
  stolen_key_loss_bounded
  Traded.charges
  valueHigh_covers
  valueLow_covers
  perToken_reads
  scaleOf_reads
  scale_eq
  Priced.range

end Vault
