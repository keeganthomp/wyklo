import LeanSVM.CPI

/-!
# A transfer hook that allows everything

Tests load this as the program a token's issuer has every transfer call. Token-2022 fails the transfer unless the
program is among its accounts, which is what a withdrawal has to be able to bring.
-/

namespace TransferHook

open LeanSVM

def entrypoint (_ : Ptr) : SolanaM Unit := return ()

end TransferHook
