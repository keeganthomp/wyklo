import Vault.Address
import Vault.Exchange
import Vault.Limits
import Vault.Markets
import Vault.Price

namespace Vault

open LeanSVM

/-- Accounts before the exchange's own. -/
abbrev swapAccounts : UInt64 := 11
/-- Data before the exchange's own. -/
abbrev swapSize : UInt64 := 22

abbrev buy : UInt8 := 0
abbrev sell : UInt8 := 1

/-- Trade through the exchange, and refuse the trade unless the vault got fair value within its limits.

The vault never signs to the exchange. It moves `amount` to an escrow, the exchange spends the escrow, and
whatever is left comes back. Then the vault counts its own balances and ignores what the exchange reported.
Jupiter collects what it buys in another of the swap authority's accounts before paying the vault. Anything a
route leaves there counts as lost, and comes back when the vault next sells that token.

Accounts: trading key (signer), vault (writable), vault USDC (writable), vault token (writable), swap authority,
escrow of what is sold (writable), mint of what is sold, token price, USDC price, token program, exchange,
then the exchange's accounts.
Data: tag, side, market, `amount` to sell, `minimumOut`, the bumps of the vault's USDC and token accounts and of
the escrow, then the exchange's data. -/
@[noinline] def swap (data dataLen count programId : UInt64) : SolanaM Unit := do
  let trader ← account 0
  let vault ← account 1
  requireVault vault programId
  requireAuthority vault trader Field.tradingKey
  let now ← unixTime
  SolanaM.require (now < (← vault.readDataU64 Field.expiresAt)) Error.tradingKeyExpired

  let side ← loadU8 data 1
  SolanaM.require (side ≤ sell) Error.unknownInstruction
  let buying := side == buy
  let number ← loadU8 data 2
  let market ← stackAlloc MarketField.size
  readMarket number market
  let usdc ← stackAlloc 32
  writeKey usdc usdcMint
  let vaultUsdc ← account 2
  let vaultToken ← account 3
  let swapAuthority ← account 4
  let escrow ← account 5
  let mint ← account 6
  let program ← account 9
  let exchange ← account 10
  requireAssociated vaultUsdc vault.keyPtr usdc (← loadU8 data 19)
  requireAssociated vaultToken vault.keyPtr (market + MarketField.mint) (← loadU8 data 20)
  Kit.requireKey swapAuthority (field vault Field.swapAuthority) Error.wrongAccounts
  requireAssociated escrow swapAuthority.keyPtr (if buying then usdc else market + MarketField.mint)
    (← loadU8 data 21)
  SolanaM.require (← keyIs program.keyPtr tokenProgram) Error.wrongAccounts
  SolanaM.require (← keyIs exchange.keyPtr exchangeProgram) Error.wrongAccounts

  -- Read before the exchange runs, so nothing it does can change them.
  let tokenPrice ← account 7
  let usdcPrice ← account 8
  SolanaM.require (← pubkeyEq (field tokenPrice PriceField.feed) (market + MarketField.feed)) Error.badPrice
  SolanaM.require (← keyIs (field usdcPrice PriceField.feed) usdcFeed) Error.badPrice
  let prices ← stackAlloc 32
  readPrice tokenPrice (← loadU32 market MarketField.exponent)
    (field vault (Field.marketsPricedAt + number.toUInt64 * 8)) now prices
  readPrice usdcPrice usdcExponent (field vault Field.usdcPricedAt) now (prices + 16)

  let source := if buying then vaultUsdc else vaultToken
  let target := if buying then vaultToken else vaultUsdc
  if number == wrappedSolMarket then syncNative program vaultToken
  let sourceBefore ← balance source
  let targetBefore ← balance target
  transferSigned program source mint escrow vault (← loadU64 data 3)
    vaultTag (field vault Field.owner) (← vault.readDataU8 Field.vaultBump)
  callExchange exchange vault swapAuthority swapAccounts count (data + swapSize) (dataLen - swapSize)

  -- The exchange could have changed who controls an account it could sign for or write to.
  requireSoleControl escrow swapAuthority.keyPtr
  requireSoleControl vaultUsdc vault.keyPtr
  requireSoleControl vaultToken vault.keyPtr
  transferSigned program escrow mint source swapAuthority (← balance escrow)
    swapTag vault.keyPtr (← vault.readDataU8 Field.swapBump)

  let sourceAfter ← balance source
  let spent := shortfall sourceBefore sourceAfter
  let received ← checkedSub64 (← balance target) targetBefore Error.tooLittleReceived
  SolanaM.require ((← loadU64 data 11) ≤ received) Error.tooLittleReceived
  let gap ← loadU64 market MarketField.gap
  if buying then
    charge vault now spent (← valueLow received (← loadU64 prices 0) (← loadU64 prices 24) gap)
  else
    charge vault now (← valueHigh spent (← loadU64 prices 8) (← loadU64 prices 16) gap) received

end Vault
