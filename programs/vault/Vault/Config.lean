import Network

/-!
# Everything the program trusts

Changing anything here means changing the program. The exchange, the source of prices, USDC and the wait before a
new token trades differ between mainnet and devnet, so they are in `networks`. The other tokens are not here at all:
`Vault/Listing.lean` keeps those on chain.
-/

namespace Vault

@[inline] def tokenProgram : Key := pubkey! "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
@[inline] def token2022Program : Key := pubkey! "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
@[inline] def associatedTokenProgram : Key := pubkey! "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
@[inline] def instructionsSysvar : Key := pubkey! "Sysvar1nstructions1111111111111111111111111"

/-! ## Prices -/

/-- USDC has a price of its own, so that a trade is still valued correctly if it loses its peg. -/
@[inline] def usdcFeed : Key := feed! "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a"
/-- USDC's price counts in units of 10^-8 dollars. -/
abbrev usdcExponent : UInt32 := 0xfffffff8

/-- Oldest price accepted, in seconds. -/
abbrev maxPriceAge : UInt64 := 10
/-- How far Solana's clock may run behind the price's own time, in seconds. -/
abbrev maxClockLag : UInt64 := 10
/-- A price is refused when its uncertainty is more than 1 part in this many (0.5%). -/
abbrev minPriceCertainty : UInt64 := 200

/-- No trades this long before or after an issuer changes how many shares its token stands for, in seconds. The price
and the token might not change at the same moment. -/
abbrev multiplierPause : UInt64 := 3_600

/-! ## Ceilings on what an owner can allow a trading key, in millionths of a USDC -/

abbrev maxLossCap : UInt64 := 1_000_000_000
abbrev maxVolumeCap : UInt64 := 1_000_000_000_000
abbrev maxSessionSeconds : UInt64 := 604_800
abbrev secondsPerDay : UInt64 := 86_400

end Vault
