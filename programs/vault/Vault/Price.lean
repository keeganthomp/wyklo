import Vault.State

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
/-- About $2.8 million at USDC's scale. Keeps the arithmetic on prices from overflowing. -/
abbrev maxPrice : UInt64 := 0x1000000000000

/-- The highest the true price of `asset` may be, or the lowest. Remembers its time, so that no older one can be used
after it. -/
@[noinline] def readPrice (vault update : AccountView) (asset now : UInt64) (highest : Bool) : SolanaM UInt64 := do
  SolanaM.require (← keyIs update.ownerPtr priceProgram) Error.badPrice
  SolanaM.require ((← update.dataLen) == PriceField.size) Error.badPrice
  SolanaM.require ((← update.readDataU64 PriceField.discriminator) == priceDiscriminator) Error.badPrice
  SolanaM.require ((← update.readDataU8 PriceField.verification) == fullyVerified) Error.badPrice
  SolanaM.require (← keyIs (field update PriceField.feed) (feed asset)) Error.badPrice
  SolanaM.require ((← update.readDataU32 PriceField.exponent) == exponent asset) Error.badPrice
  -- A negative price or time reads as a huge one and is refused.
  let price ← update.readDataU64 PriceField.price
  SolanaM.require (0 < price && price ≤ maxPrice) Error.badPrice
  let confidence ← update.readDataU64 PriceField.confidence
  SolanaM.require (confidence ≤ price / minPriceCertainty) Error.badPrice
  let publishedAt ← update.readDataU64 PriceField.publishedAt
  SolanaM.require (publishedAt ≤ now + maxClockLag) Error.stalePrice
  SolanaM.require (now ≤ publishedAt + maxPriceAge) Error.stalePrice
  let last := field vault (Field.pricedAt + asset * 4)
  SolanaM.require ((← loadU32 last 0).toUInt64 ≤ publishedAt) Error.stalePrice
  storeU32 last 0 publishedAt.toUInt32
  return if highest then price + confidence else price - confidence

/-- The most `units` of `asset` can be worth in USDC: what the vault gives up when it sells. -/
@[inline] def valueHigh (asset units priceHigh usdcLow : UInt64) : SolanaM UInt64 :=
  Math.mulDiv64Ceil units priceHigh (usdcLow * scale asset)

/-- The least `units` of `asset` can be worth in USDC: what the vault gets when it buys. -/
@[inline] def valueLow (asset units priceLow usdcHigh : UInt64) : SolanaM UInt64 :=
  Math.mulDiv64 units priceLow (usdcHigh * scale asset)

end Vault
