import LeanSVM.CPI

/-! # Error codes a client can tell apart. Everything else fails with a standard Solana code. -/

namespace Vault.Error

open LeanSVM

abbrev unknownInstruction : UInt64 := Err.custom 1
abbrev wrongAccounts : UInt64 := Err.custom 2
abbrev wrongAddress : UInt64 := Err.custom 3
abbrev notAVault : UInt64 := Err.custom 4
abbrev notAuthorized : UInt64 := Err.custom 5
abbrev tradingKeyExpired : UInt64 := Err.custom 6
abbrev badLimits : UInt64 := Err.custom 7
abbrev badTokenAccount : UInt64 := Err.custom 8
abbrev badPrice : UInt64 := Err.custom 9
abbrev stalePrice : UInt64 := Err.custom 10
abbrev badRoute : UInt64 := Err.custom 11
abbrev tooLittleReceived : UInt64 := Err.custom 12
abbrev lossLimit : UInt64 := Err.custom 13
abbrev volumeLimit : UInt64 := Err.custom 14
abbrev calledByProgram : UInt64 := Err.custom 15
abbrev notListed : UInt64 := Err.custom 16

end Vault.Error
