import Vault.State

/-!
# The limits on a trading key

Two allowances, one for value lost and one for value traded. Each refills steadily and takes a day to fill up.
Nothing resets at midnight, so the allowance cannot be spent twice a moment apart, and a gain never adds to it.

`Vault.Proofs.Limits` proves what these functions guarantee.
-/

namespace Vault

open LeanSVM

/-- How much more `a` is than `b`, or zero. -/
def excess (a b : UInt64) : UInt64 :=
  if a ≤ b then 0 else a - b

/-- What is left of an allowance after refilling for `seconds`. -/
def refill (cap left seconds : UInt64) : UInt64 :=
  if secondsPerDay ≤ seconds then cap
  else
    let more := left + cap * seconds / secondsPerDay
    if cap ≤ more then cap else more

/-- Take a trade out of both allowances, or refuse it. -/
@[noinline] def charge (vault : AccountView) (now valueIn valueOut : UInt64) : SolanaM Unit := do
  let last ← vault.readDataU64 Field.refilledAt
  let seconds := excess now last
  let lossLeft := refill (← vault.readDataU64 Field.lossCap) (← vault.readDataU64 Field.lossLeft) seconds
  let volumeLeft := refill (← vault.readDataU64 Field.volumeCap) (← vault.readDataU64 Field.volumeLeft) seconds
  let lost := excess valueIn valueOut
  SolanaM.require (lost ≤ lossLeft) Error.lossLimit
  SolanaM.require (valueIn ≤ volumeLeft) Error.volumeLimit
  vault.writeDataU64 Field.lossLeft (lossLeft - lost)
  vault.writeDataU64 Field.volumeLeft (volumeLeft - valueIn)
  vault.writeDataU64 Field.refilledAt (last + seconds)

end Vault
