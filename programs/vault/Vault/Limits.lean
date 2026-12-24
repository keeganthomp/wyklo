import Vault.Config
import Vault.State

/-!
# The limits on a trading key

Two allowances, one for value lost and one for value traded. Each refills steadily up to its cap. Nothing
resets at midnight, so the allowance cannot be spent twice a moment apart, and a gain never adds to it.

`Vault.Proofs.Limits` proves what these functions guarantee.
-/

namespace Vault

open LeanSVM

/-- Longest wait counted, about 12 days. Keeps `rate * elapsed` far from overflow. -/
abbrev maxElapsed : UInt64 := 0x100000

/-- Seconds since `last`. Zero if the clock went back. -/
def elapsed (last now : UInt64) : UInt64 :=
  if now ≤ last then 0
  else if now - last < maxElapsed then now - last
  else maxElapsed

/-- What is left of an allowance after refilling for `dt` seconds. -/
def refill (cap left rate dt : UInt64) : UInt64 :=
  if cap ≤ left then cap
  else if cap - left ≤ rate * dt then cap
  else left + rate * dt

/-- How much less came back than went out. -/
def shortfall (valueIn valueOut : UInt64) : UInt64 :=
  if valueIn ≤ valueOut then 0 else valueIn - valueOut

/-- Take a trade out of both allowances, or refuse it. -/
@[noinline] def charge (vault : AccountView) (now valueIn valueOut : UInt64) : SolanaM Unit := do
  let last ← vault.readDataU64 Field.refilledAt
  let dt := elapsed last now
  let loss := refill (← vault.readDataU64 Field.lossCap) (← vault.readDataU64 Field.lossLeft)
    (← vault.readDataU64 Field.lossPerSecond) dt
  let volume := refill (← vault.readDataU64 Field.volumeCap) (← vault.readDataU64 Field.volumeLeft)
    (← vault.readDataU64 Field.volumePerSecond) dt
  let lost := shortfall valueIn valueOut
  SolanaM.require (lost ≤ loss) Error.lossLimit
  SolanaM.require (valueIn ≤ volume) Error.volumeLimit
  vault.writeDataU64 Field.lossLeft (loss - lost)
  vault.writeDataU64 Field.volumeLeft (volume - valueIn)
  vault.writeDataU64 Field.refilledAt (if now ≤ last then last else now)

/-- A cap within its ceiling, that takes at least a day to refill. -/
@[inline] def requireAllowance (cap perSecond ceiling : UInt64) : SolanaM Unit := do
  SolanaM.require (cap ≤ ceiling) Error.badLimits
  SolanaM.require (perSecond ≤ cap / secondsPerDay) Error.badLimits

end Vault
