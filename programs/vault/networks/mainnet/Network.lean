import Vault.Pubkey

/-! # Mainnet: real tokens, traded through Jupiter -/

namespace Vault

/-- Jupiter's swap program: the only exchange a trade can call. -/
@[inline] def exchangeProgram : Key := pubkey! "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"

/-- Pyth's receiver, which only stores prices that Pyth signed. -/
@[inline] def priceProgram : Key := pubkey! "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"

/-- The token every other is bought with and sold for. -/
@[inline] def usdcMint : Key := pubkey! "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"

/-- How long a new or changed listing waits before anyone can trade it, in seconds: three days, for owners to see it
and turn trading off if it looks wrong. -/
abbrev listingDelay : UInt64 := 259_200

end Vault
