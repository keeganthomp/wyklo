import Network

/-!
# Everything the program trusts

There is no admin and no settings account. Changing anything here means changing the program. The tokens, the
exchange and the source of prices differ between mainnet and devnet, so they are in `networks`.
-/

namespace Vault

@[inline] def tokenProgram : Key := pubkey! "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
@[inline] def associatedTokenProgram : Key := pubkey! "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
@[inline] def instructionsSysvar : Key := pubkey! "Sysvar1nstructions1111111111111111111111111"

/-! ## Assets

What a vault trades, by number. Number 0 is USDC, which has a price of its own so that a trade is still valued
correctly if USDC loses its peg. The others are bought and sold for USDC, and each needs a Pyth feed for that very
token, since the price is how the vault spots a bad trade. Append new ones: a vault remembers the last price it
used by number. -/

abbrev usdc : UInt64 := 0
abbrev assetCount : UInt64 := 8

/-- Pyth's id for each price. Bitcoin and Ether are Wormhole's versions here. If Wormhole failed, Ether's feed would
not show it. -/
@[inline] def feed (asset : UInt64) : Key := feeds! asset [
  "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", -- USDC
  "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", -- SOL
  "c9d8b075a5c69303365ae23633d4e085199bf5c520a3b90fed1322a0342ffc33", -- BTC
  "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", -- ETH
  "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", -- JUP
  "91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a", -- RAY
  "72b021217ca3fe68922a19aaf990109cb9d84e9ad004b4d2025ad6f529314419", -- BONK
  "4ca4beeca86f0d164160323817a4e42b10010a724c2217c6ee41b54cd4cc61fc"] -- WIF

/-- Each feed counts in units of 10^this dollars: -8, but -10 for BONK. -/
@[inline] def exponent (asset : UInt64) : UInt32 := if asset == 6 then 0xfffffff6 else 0xfffffff8

/-- How many of a token's units times its feed's units make a millionth of a USDC:
10^(the token's decimals - its feed's exponent - 14). -/
@[inline] def scale (asset : UInt64) : UInt64 :=
  if asset == 1 then 1000 -- SOL has 9 decimals
  else if asset == 2 || asset == 3 then 100 -- BTC and ETH have 8
  else if asset == 6 then 10 -- BONK has 5
  else 1 -- the rest have 6

/-! ## Prices -/

/-- Oldest price accepted, in seconds. -/
abbrev maxPriceAge : UInt64 := 10
/-- How far Solana's clock may run behind the price's own time, in seconds. -/
abbrev maxClockLag : UInt64 := 10
/-- A price is refused when its uncertainty is more than 1 part in this many (0.5%). -/
abbrev minPriceCertainty : UInt64 := 200

/-! ## Ceilings on what an owner can allow a trading key, in millionths of a USDC -/

abbrev maxLossCap : UInt64 := 1_000_000_000
abbrev maxVolumeCap : UInt64 := 1_000_000_000_000
abbrev maxSessionSeconds : UInt64 := 604_800
abbrev secondsPerDay : UInt64 := 86_400

end Vault
