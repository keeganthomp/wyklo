import Vault.Config

/-!
# A program that passes itself off as a token program

Tests give it a blank account at the address where a vault's tokens would be if this were a token program. In the
middle of a trade it hands the account to the real one, which makes it a real token account at the wrong address.
-/

namespace Impostor

open LeanSVM Vault

/-- Give the first account, which nothing comes before, to the token program. -/
def entrypoint (mem : Ptr) : SolanaM Unit := writeKey (AccountView.ownerPtr (mem + 8)) tokenProgram

end Impostor
