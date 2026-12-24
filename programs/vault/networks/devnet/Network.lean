import Vault.Pubkey

/-! # Devnet: test tokens that anyone can mint

Jupiter and the real tokens are not on devnet. The exchange here is `tests/HostileExchange.lean`, which makes any
trade it is told to, good or bad, and mints the tokens. Pyth charges for fresh prices, so they come from
`tests/TestPrices.lean`, where anyone can post one.
-/

namespace Vault

/-- The stand-in for Jupiter: the only exchange a trade can call. -/
@[inline] def exchangeProgram : Key := pubkey! "AgDeM1e913tgDZLpNSGnQ8vzeUp6G8xCu1wfFZsfsS8B"

/-- The stand-in for Pyth. -/
@[inline] def priceProgram : Key := pubkey! "FBSTwLDErTURtkeCcDo3aQFk5jbkJVcAUcJva9vtC4ag"

/-- The token every other is bought with and sold for. -/
@[inline] def usdcMint : Key := pubkey! "EBcLL4YbCudRqWrLHSryZZnbSWF3WT2LGrBDB9QFXMYE"

/-- Test tokens can be traded as soon as they are listed. -/
abbrev listingDelay : UInt64 := 0

end Vault
