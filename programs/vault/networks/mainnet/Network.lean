import Vault.Pubkey

/-! # Mainnet: real tokens, traded through Jupiter -/

namespace Vault

/-- Jupiter's swap program: the only exchange a trade can call. -/
@[inline] def exchangeProgram : Key := pubkey! "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"

/-- Pyth's receiver, which only stores prices that Pyth signed. -/
@[inline] def priceProgram : Key := pubkey! "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"

@[inline] def usdcMint : Key := pubkey! "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
@[inline] def solMint : Key := pubkey! "So11111111111111111111111111111111111111112"
@[inline] def bitcoinMint : Key := pubkey! "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh"
@[inline] def etherMint : Key := pubkey! "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"
@[inline] def jupMint : Key := pubkey! "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"
@[inline] def rayMint : Key := pubkey! "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"
@[inline] def bonkMint : Key := pubkey! "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
@[inline] def wifMint : Key := pubkey! "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"

/-- The market whose token is wrapped SOL, which can be topped up with a plain SOL transfer. -/
@[inline] def wrappedSolMarket : UInt8 := 0

end Vault
