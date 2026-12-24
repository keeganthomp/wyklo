import Vault.Pubkey

/-!
# Everything the program trusts

There is no admin and no settings account. Changing anything here means changing the program.
-/

namespace Vault

/-! ## The one market: SOL for USDC -/

@[inline] def usdcMint : Key := pubkey! "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
/-- Wrapped SOL. -/
@[inline] def solMint : Key := pubkey! "So11111111111111111111111111111111111111112"

/-- Jupiter's swap program: the only exchange a trade can call. -/
@[inline] def exchangeProgram : Key := pubkey! "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"

@[inline] def tokenProgram : Key := pubkey! "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
@[inline] def associatedTokenProgram : Key := pubkey! "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"

@[inline] def instructionsSysvar : Key := pubkey! "Sysvar1nstructions1111111111111111111111111"

/-! ## Prices: Pyth updates checked by its receiver program -/

@[inline] def priceProgram : Key := pubkey! "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
@[inline] def solFeed : Key := feed! "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d"
/-- USDC has its own feed, so a trade is still valued correctly if USDC loses its peg. -/
@[inline] def usdcFeed : Key := feed! "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a"

/-- Oldest price accepted, in seconds. -/
abbrev maxPriceAge : UInt64 := 10
/-- How far Solana's clock may run behind the price's own time, in seconds. -/
abbrev maxClockLag : UInt64 := 10
/-- A price is refused when its uncertainty is more than 1 part in this many (0.5%). -/
abbrev minPriceCertainty : UInt64 := 200

/-! ## Ceilings on what an owner can allow a trading key

Amounts are millionths of a USDC.
-/

abbrev maxLossCap : UInt64 := 1_000_000_000
abbrev maxVolumeCap : UInt64 := 1_000_000_000_000
abbrev maxSessionSeconds : UInt64 := 604_800
abbrev secondsPerDay : UInt64 := 86_400

end Vault
