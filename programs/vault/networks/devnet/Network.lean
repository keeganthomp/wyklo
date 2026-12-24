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

/-- The mint of each asset, in the order of `Vault/Config.lean`. -/
@[inline] def mint (asset : UInt64) : Key := pubkeys! asset [
  "EBcLL4YbCudRqWrLHSryZZnbSWF3WT2LGrBDB9QFXMYE",
  "APcLYvcrikF648kneSkNqQhhHzvxvPZ7bK9qhUba1noz",
  "6rESit1PNuvpoxiVT3bhV6vpyRA3akAKD3e1WCWoEDXt",
  "9LAxYE6P7mKK16h5rmvfbLu2H898CibqMd9r7X6NqE66",
  "6UUENde6PComztWVYaL7wZBo9g8SwgHoiS7JwnsH7MBH",
  "4EDN5r3KJN7NrUz8NiXbkHXNLBpZMC1XfnCY3XEkTh7t",
  "GyekvKch64izy9NmmbnKdjX8FVwrMzA15Hc2Fo743CRJ",
  "Gmma7zWKYngQLMvG1virwvMCyPh33Ub7CK5sEvKwZSAY"]

/-- None of the test tokens is wrapped SOL. -/
abbrev wrappedSol : UInt64 := 0xff

end Vault
