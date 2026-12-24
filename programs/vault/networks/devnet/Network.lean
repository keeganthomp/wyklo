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

@[inline] def usdcMint : Key := pubkey! "EBcLL4YbCudRqWrLHSryZZnbSWF3WT2LGrBDB9QFXMYE"
@[inline] def solMint : Key := pubkey! "APcLYvcrikF648kneSkNqQhhHzvxvPZ7bK9qhUba1noz"
@[inline] def bitcoinMint : Key := pubkey! "6rESit1PNuvpoxiVT3bhV6vpyRA3akAKD3e1WCWoEDXt"
@[inline] def etherMint : Key := pubkey! "9LAxYE6P7mKK16h5rmvfbLu2H898CibqMd9r7X6NqE66"
@[inline] def jupMint : Key := pubkey! "6UUENde6PComztWVYaL7wZBo9g8SwgHoiS7JwnsH7MBH"
@[inline] def rayMint : Key := pubkey! "4EDN5r3KJN7NrUz8NiXbkHXNLBpZMC1XfnCY3XEkTh7t"
@[inline] def bonkMint : Key := pubkey! "GyekvKch64izy9NmmbnKdjX8FVwrMzA15Hc2Fo743CRJ"
@[inline] def wifMint : Key := pubkey! "Gmma7zWKYngQLMvG1virwvMCyPh33Ub7CK5sEvKwZSAY"

/-- No market: this SOL is a test token, not wrapped SOL. -/
@[inline] def wrappedSolMarket : UInt8 := 255

end Vault
