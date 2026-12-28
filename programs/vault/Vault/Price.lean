import Vault.Listing
import Vault.Token

/-!
# Prices

Anyone can post a signed Pyth price, so whoever sends a trade picks which one it uses. These checks leave
little to pick from: the price must be fully verified, seconds old, certain, and no older than the last one
this vault used. Without the last, a thief could go back and forth between a high price and a low one.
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

/-- The highest the true price in `update` may be, or the lowest. The caller checks whose price it is. `vault` has the
time of the last one at `last`. -/
@[noinline] def readPrice (vault update : AccountView) (last now : UInt64) (highest : Bool) : SolanaM UInt64 := do
  SolanaM.require (← keyIs update.ownerPtr priceProgram) Error.badPrice
  SolanaM.require ((← update.dataLen) == PriceField.size) Error.badPrice
  SolanaM.require ((← update.readDataU64 PriceField.discriminator) == priceDiscriminator) Error.badPrice
  SolanaM.require ((← update.readDataU8 PriceField.verification) == fullyVerified) Error.badPrice
  -- A negative price or time reads as a huge one and is refused.
  let price ← update.readDataU64 PriceField.price
  SolanaM.require (0 < price && price ≤ maxPrice) Error.badPrice
  let confidence ← update.readDataU64 PriceField.confidence
  SolanaM.require (confidence ≤ price / minPriceCertainty) Error.badPrice
  let publishedAt ← update.readDataU64 PriceField.publishedAt
  SolanaM.require (publishedAt ≤ now + maxClockLag) Error.stalePrice
  SolanaM.require (now ≤ publishedAt + maxPriceAge) Error.stalePrice
  SolanaM.require ((← vault.readDataU32 last).toUInt64 ≤ publishedAt) Error.stalePrice
  return if highest then price + confidence else price - confidence

/-- Remember when these prices were published, so that no older one can be used after either. -/
@[inline] def rememberPrices (vault token usdc : AccountView) : SolanaM Unit := do
  let tokenAt ← token.readDataU32 PriceField.publishedAt
  let usdcAt ← usdc.readDataU32 PriceField.publishedAt
  vault.writeDataU32 Field.tokenPricedAt tokenAt
  vault.writeDataU32 Field.usdcPricedAt usdcAt

/-! ## Shares and tokens

Stock tokens keep a multiplier in their mint: how many shares each token stands for, which dividends and splits
change. If Pyth's price is for a share, a token is worth that many times more. The multiplier is a 64-bit float, and
Token-2022 stores it with the next one and when that takes over. -/

namespace Multiplier
/-- Extension 25, which is 56 bytes long. -/
abbrev tag : UInt32 := 0x380019
abbrev current : UInt64 := 36
abbrev changesAt : UInt64 := 44
abbrev next : UInt64 := 52
abbrev size : UInt64 := 60
end Multiplier

/-- A float's 53 significant bits, for one that is not tiny. -/
def mantissa (bits : UInt64) : UInt64 := (bits &&& 0xfffffffffffff) ||| 0x10000000000000
/-- Its sign and exponent. -/
def power (bits : UInt64) : UInt64 := bits >>> 52

/-- The price of a token from the price of a share, rounded up or down. The same price if the listing says it is a
token's already. -/
@[noinline] def perToken (mint listing : AccountView) (now price : UInt64) (up : Bool) : SolanaM UInt64 := do
  let offset ← listing.readDataU64 ListingField.multiplier
  if offset == 0 then return price
  let len ← mint.dataLen
  SolanaM.require (Multiplier.size ≤ len && offset ≤ len - Multiplier.size) Error.notListed
  let at_ := field mint offset
  SolanaM.require ((← loadU32 at_ 0) == Multiplier.tag) Error.notListed
  let changesAt ← loadU64 at_ Multiplier.changesAt
  SolanaM.require (now + multiplierPause < changesAt || changesAt + multiplierPause < now) Error.badPrice
  let bits ← loadU64 at_ (if now < changesAt then Multiplier.current else Multiplier.next)
  -- From about a thousandth to about two thousand. A negative one reads as a huge one.
  SolanaM.require (1013 ≤ power bits && power bits ≤ 1033) Error.badPrice
  let billionths := mantissa bits >>> (1045 - power bits) -- 2^-30 each
  if up then Math.mulDiv64Ceil price (billionths + 1) 0x40000000 else Math.mulDiv64 price billionths 0x40000000

/-! ## Value -/

/-- A token's units times its price make this many millionths of a USDC's worth, as a power of ten: the token's
decimals and its price's, less the 14 that USDC has. -/
@[inline] def scaleOf (mint update : AccountView) : SolanaM UInt64 := do
  SolanaM.require (TokenField.mintSize ≤ (← mint.dataLen)) Error.notListed
  let decimals := (← mint.readDataU8 TokenField.mintDecimals).toUInt64
  let places := decimals + (0 - (← update.readDataU32 PriceField.exponent)).toUInt64
  SolanaM.require (14 ≤ places && places ≤ 17) Error.notListed
  return places - 14

@[inline] def scale (tens : UInt64) : UInt64 :=
  if tens == 3 then 1000 else if tens == 2 then 100 else if tens == 1 then 10 else 1

/-- The most `units` can be worth in USDC: what the vault gives up when it sells. -/
@[inline] def valueHigh (tens units priceHigh usdcLow : UInt64) : SolanaM UInt64 :=
  Math.mulDiv64Ceil units priceHigh (usdcLow * scale tens)

/-- The least `units` can be worth in USDC: what the vault gets when it buys. -/
@[inline] def valueLow (tens units priceLow usdcHigh : UInt64) : SolanaM UInt64 :=
  Math.mulDiv64 units priceLow (usdcHigh * scale tens)

end Vault
