import Vault.Exchange
import Vault.Limits
import Vault.Price
import Vault.Token

namespace Vault

open LeanSVM

/-- Accounts before the exchange's own. -/
abbrev swapAccounts : UInt64 := 12
/-- Data before the exchange's own. -/
abbrev swapSize : UInt64 := 18

abbrev buySol : UInt8 := 0
abbrev sellSol : UInt8 := 1

/-- Trade through the exchange, and refuse the trade unless the vault got fair value within its limits.

The vault never signs to the exchange. It moves `amount` to an escrow, the exchange spends the escrow, and
whatever is left comes back. Then the vault counts its own balances and ignores what the exchange reported.
Jupiter collects what it buys in the second escrow before paying the vault. Anything it left there would count
as lost, and come back with the next trade the other way.

Accounts: trading key (signer), vault (writable), vault USDC (writable), vault SOL (writable), swap authority,
escrow of the token sold (writable), escrow of the token bought (writable), mint of the token sold, SOL price, USDC price, token program, exchange,
then the exchange's accounts.
Data: tag, side, `amount` to sell, `minimumOut`, then the exchange's data. -/
@[noinline] def swap (data dataLen count programId : UInt64) : SolanaM Unit := do
  let trader ← account 0
  let vault ← account 1
  requireVault vault programId
  requireAuthority vault trader Field.tradingKey
  let now ← unixTime
  SolanaM.require (now < (← vault.readDataU64 Field.expiresAt)) Error.tradingKeyExpired

  let side ← loadU8 data 1
  SolanaM.require (side ≤ sellSol) Error.unknownInstruction
  let buying := side == buySol
  let vaultUsdc ← account 2
  let vaultSol ← account 3
  let swapAuthority ← account 4
  let escrow ← account 5
  let otherEscrow ← account 6
  let mint ← account 7
  let program ← account 10
  let exchange ← account 11
  Kit.requireKey vaultUsdc (field vault Field.vaultUsdc) Error.wrongAccounts
  Kit.requireKey vaultSol (field vault Field.vaultSol) Error.wrongAccounts
  Kit.requireKey swapAuthority (field vault Field.swapAuthority) Error.wrongAccounts
  Kit.requireKey escrow (field vault (if buying then Field.swapUsdc else Field.swapSol)) Error.wrongAccounts
  Kit.requireKey otherEscrow (field vault (if buying then Field.swapSol else Field.swapUsdc)) Error.wrongAccounts
  SolanaM.require (← keyIs program.keyPtr tokenProgram) Error.wrongAccounts
  SolanaM.require (← keyIs exchange.keyPtr exchangeProgram) Error.wrongAccounts

  -- Read before the exchange runs, so nothing it does can change them.
  let solPrice ← account 8
  let usdcPrice ← account 9
  SolanaM.require (← keyIs (field solPrice PriceField.feed) solFeed) Error.badPrice
  SolanaM.require (← keyIs (field usdcPrice PriceField.feed) usdcFeed) Error.badPrice
  let prices ← stackAlloc 32
  readPrice solPrice (field vault Field.solPricedAt) now prices
  readPrice usdcPrice (field vault Field.usdcPricedAt) now (prices + 16)

  let source := if buying then vaultUsdc else vaultSol
  let target := if buying then vaultSol else vaultUsdc
  syncNative program vaultSol
  let sourceBefore ← balance source
  let targetBefore ← balance target
  transferSigned program source mint escrow vault (← loadU64 data 2)
    vaultTag (field vault Field.owner) (← vault.readDataU8 Field.vaultBump)
  callExchange exchange vault swapAuthority swapAccounts count (data + swapSize) (dataLen - swapSize)

  -- The exchange could have changed who controls an account it could sign for or write to.
  requireSoleControl escrow swapAuthority.keyPtr
  requireSoleControl otherEscrow swapAuthority.keyPtr
  requireSoleControl vaultUsdc vault.keyPtr
  requireSoleControl vaultSol vault.keyPtr
  transferSigned program escrow mint source swapAuthority (← balance escrow)
    swapTag vault.keyPtr (← vault.readDataU8 Field.swapBump)

  let sourceAfter ← balance source
  let spent := shortfall sourceBefore sourceAfter
  let received ← checkedSub64 (← balance target) targetBefore Error.tooLittleReceived
  SolanaM.require ((← loadU64 data 10) ≤ received) Error.tooLittleReceived
  if buying then
    charge vault now spent (← solValueLow received (← loadU64 prices 0) (← loadU64 prices 24))
  else
    charge vault now (← solValueHigh spent (← loadU64 prices 8) (← loadU64 prices 16)) received

end Vault
