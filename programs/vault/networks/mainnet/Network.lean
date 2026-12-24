import Vault.Pubkey

/-! # Mainnet: real tokens, traded through Jupiter -/

namespace Vault

/-- Jupiter's swap program: the only exchange a trade can call. -/
@[inline] def exchangeProgram : Key := pubkey! "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"

/-- Pyth's receiver, which only stores prices that Pyth signed. -/
@[inline] def priceProgram : Key := pubkey! "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"

/-- The mint of each asset, in the order of `Vault/Config.lean`. -/
@[inline] def mint (asset : UInt64) : Key := pubkeys! asset [
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "So11111111111111111111111111111111111111112",
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"]

/-- The asset that is wrapped SOL. A plain SOL transfer to its token account adds to it. -/
abbrev wrappedSol : UInt64 := 1

end Vault
