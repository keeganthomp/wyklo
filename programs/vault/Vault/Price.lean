import Vault.State
import Vault.Config

/-!
# Prices

Anyone can post a signed Pyth price, so whoever sends a trade picks which one it uses. These checks leave
little to pick from: the price must be fully verified, seconds old, certain, and no older than the last one
this vault used.
-/

namespace Vault

open LeanSVM

/-! Offsets into Pyth's `PriceUpdateV2` account with full verification, which takes one byte. -/
namespace PriceField
abbrev discriminator : UInt64 := 0
abbrev verification : UInt64 := 40
abbrev feed : UInt64 := 41
abbrev price : UInt64 := 73
abbrev confidence : UInt64 := 81
abbrev exponent : UInt64 := 89
abbrev publishedAt : UInt64 := 93
abbrev size : UInt64 := 134
end PriceField

/-- The first 8 bytes of `sha256("account:PriceUpdateV2")`. -/
abbrev priceDiscriminator : UInt64 := 0xcdf47e9d6323f122
abbrev fullyVerified : UInt8 := 1
/-- USDC's feed counts in hundred-millionths of a dollar. -/
abbrev usdcExponent : UInt32 := 0xfffffff8 -- -8
/-- About $2.8 million at that scale. Keeps the arithmetic on prices from overflowing. -/
abbrev maxPrice : UInt64 := 0x1000000000000

/-- Write the lowest and highest the true price may be to `out`, after every check but the feed's id.
`pricedAt` is where the vault keeps the time of the last price it used from this feed. A price in any scale but
`exponent` is refused. -/
@[noinline] def readPrice (update : AccountView) (exponent : UInt32) (pricedAt now out : UInt64) :
    SolanaM Unit := do
  SolanaM.require (← keyIs update.ownerPtr priceProgram) Error.badPrice
  SolanaM.require ((← update.dataLen) == PriceField.size) Error.badPrice
  SolanaM.require ((← update.readDataU64 PriceField.discriminator) == priceDiscriminator) Error.badPrice
  SolanaM.require ((← update.readDataU8 PriceField.verification) == fullyVerified) Error.badPrice
  SolanaM.require ((← update.readDataU32 PriceField.exponent) == exponent) Error.badPrice
  -- A negative price or time reads as a huge one and is refused.
  let price ← update.readDataU64 PriceField.price
  SolanaM.require (0 < price && price ≤ maxPrice) Error.badPrice
  let confidence ← update.readDataU64 PriceField.confidence
  SolanaM.require (confidence ≤ price / minPriceCertainty) Error.badPrice
  let publishedAt ← update.readDataU64 PriceField.publishedAt
  SolanaM.require (publishedAt ≤ now + maxClockLag) Error.stalePrice
  SolanaM.require (now ≤ publishedAt + maxPriceAge) Error.stalePrice
  SolanaM.require ((← loadU64 pricedAt) ≤ publishedAt) Error.stalePrice
  storeU64 pricedAt 0 publishedAt
  storeU64 out 0 (price - confidence)
  storeU64 out 8 (price + confidence)

/-- The most `units` of a market's token can be worth in USDC: what the vault gives up when it sells. -/
@[inline] def valueHigh (units priceHigh usdcLow gap : UInt64) : SolanaM UInt64 :=
  Math.mulDiv64Ceil units priceHigh (usdcLow * gap)

/-- The least `units` of a market's token can be worth in USDC: what the vault gets when it buys. -/
@[inline] def valueLow (units priceLow usdcHigh gap : UInt64) : SolanaM UInt64 :=
  Math.mulDiv64 units priceLow (usdcHigh * gap)

end Vault
