import Vault.Limits
import Vault.Price
import Vault.Token

/-!
# Trading

The route comes from whoever holds the trading key, so treat it as hostile. The exchange never gets the vault's
signature. It gets the trading key's, which can spend one amount from one account while the trade runs.
-/

namespace Vault

open LeanSVM

/-- Accounts before the exchange's own. -/
abbrev swapAccounts : UInt64 := 6
/-- Data before the exchange's own. -/
abbrev swapSize : UInt64 := 21

abbrev buy : UInt8 := 0
abbrev sell : UInt8 := 1

/-- Call the exchange with the instruction's accounts from `i` on. Only the trading key's signature goes with them,
whoever else signed the transaction, and what the vault itself stores stays out of reach. -/
def Memory.exchange (mem : Memory) (infos : Ptr) (i count : UInt64) : SolanaM Unit := do
  if h : i < count then
    let acc ← mem.account i
    SolanaM.require (acc != (← mem.account 1)) Error.badRoute
    if acc == (← mem.account 0) then mem.pass infos (i - swapAccounts) acc 0 1
    else mem.pass infos (i - swapAccounts) acc (← rawLoadU8 (acc + ABI.accIsWritableOffset)) 0
    mem.exchange infos (i + 1) count
  else mem.invoke infos ((i - swapAccounts) &&& 63) 0
termination_by count.toNat - i.toNat
decreasing_by
  have := UInt64.lt_iff_toNat_lt.mp h
  have := count.toNat_lt
  rw [UInt64.toNat_add, UInt64.toNat_one]
  omega

/-- How much of `asset` is in `acc`. Counts wrapped SOL by the SOL behind it, or the exchange could have the token
program notice SOL that was sent straight to the account, and pass it off as proceeds. -/
@[noinline] def held (acc : AccountView) (asset : UInt64) : SolanaM UInt64 :=
  if asset == wrappedSol then acc.lamports else acc.readDataU64 TokenField.amount

/-- Trade through the exchange, and refuse the trade unless the vault got fair value within its limits.

The vault approves the trading key to spend `amount`, and the exchange takes it. Then the vault counts its own
balances, ignoring what the exchange reported, and makes sure that nothing is left approved.

Accounts: trading key (signer), vault (writable), vault USDC (writable), vault token (writable), token price, USDC
price, then the exchange's accounts, with the exchange and the token program among them.
Data: tag, side, asset, `amount` to sell, `minimumOut`, the bumps of the vault's USDC and token accounts, then the
exchange's data. -/
@[noinline] def swap (mem : Memory) (infos data : Ptr) (len count : UInt64) : SolanaM Unit := do
  -- Everything the exchange could change is read before it runs.
  let trader ← mem.account 0
  let vault ← mem.account 1
  let vaultUsdc ← mem.account 2
  let vaultToken ← mem.account 3
  requireVault vault trader Field.tradingKey (data + len)
  let side ← loadU8 data 1
  SolanaM.require (side ≤ sell) Error.unknownInstruction
  let buying := side == buy
  let asset := (← loadU8 data 2).toUInt64
  SolanaM.require (usdc < asset && asset < assetCount) Error.unknownInstruction
  let minimumOut ← loadU64 data 11
  let usdcBefore ← held vaultUsdc usdc
  let tokenBefore ← held vaultToken asset
  let expiresAt ← vault.readDataU64 Field.expiresAt
  let now ← unixTime
  SolanaM.require (now < expiresAt) Error.tradingKeyExpired
  requireAssociated vaultUsdc vault usdc (← loadU8 data 19)
  requireAssociated vaultToken vault asset (← loadU8 data 20)

  let tokenPrice ← readPrice vault (← mem.account 4) asset now (!buying)
  let usdcPrice ← readPrice vault (← mem.account 5) usdc now buying

  mem.signAsVault (field vault Field.owner) (field vault Field.bump)
  writeKey mem.program tokenProgram
  storeU8 mem.data 0 TokenTag.approve
  storeU64 mem.data 1 (← loadU64 data 3)
  mem.pass infos 0 (if buying then vaultUsdc else vaultToken) 1 0
  mem.pass infos 1 trader 0 0
  mem.pass infos 2 vault 0 1
  mem.call infos mem.program 3 mem.data 9

  writeKey mem.program exchangeProgram
  CPI.writeInstruction mem.header mem.program mem.metas (count - swapAccounts) (data + swapSize) (len - swapSize)
  mem.exchange infos swapAccounts count

  requireSoleControl vaultUsdc vault
  requireSoleControl vaultToken vault
  let usdcAfter ← held vaultUsdc usdc
  let tokenAfter ← held vaultToken asset
  if buying then
    let received ← checkedSub64 tokenAfter tokenBefore Error.tooLittleReceived
    SolanaM.require (minimumOut ≤ received) Error.tooLittleReceived
    charge vault now (excess usdcBefore usdcAfter) (← valueLow asset received tokenPrice usdcPrice)
  else
    let received ← checkedSub64 usdcAfter usdcBefore Error.tooLittleReceived
    SolanaM.require (minimumOut ≤ received) Error.tooLittleReceived
    charge vault now (← valueHigh asset (excess tokenBefore tokenAfter) tokenPrice usdcPrice) received

end Vault
