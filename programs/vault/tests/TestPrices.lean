import Vault.Accounts
import Vault.Price

/-!
# Test prices

Stands in for Pyth on devnet, where signed prices cost money. It copies whatever it is given into a price account,
so anyone can post any price, the same way anyone can mint the test tokens. The price account has to sign, so a
price can only be changed by whoever made it.
-/

namespace TestPrices

open LeanSVM Vault

def entrypoint (input : Ptr) : SolanaM Unit := do
  SolanaM.require ((← loadU64 input 0) == 1) Error.wrongAccounts
  let accountsEnd ← indexAccounts (input + 8) 0 1
  let update ← account 0
  SolanaM.require (← update.isSigner) Error.notAuthorized
  SolanaM.require ((← update.dataLen) == PriceField.size) Error.wrongAccounts
  SolanaM.require ((← loadU64 accountsEnd 0) == PriceField.size) Err.invalidInstructionData
  memcpy update.dataPtr (accountsEnd + 8) PriceField.size

end TestPrices
