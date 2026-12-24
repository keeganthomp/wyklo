import Kit
import Vault.Accounts

/-!
# What a vault stores

One account per owner, at the address derived from the owner's key. The vault's tokens are in the standard
token accounts of that address, so only this program can move them.
-/

namespace Vault

open LeanSVM Kit

/-- "WYKLOV01". Marks a vault and its layout version. -/
abbrev vaultMagic : UInt64 := 0x3130564f4c4b5957
abbrev vaultSize : UInt64 := 320

/-- "vlt:" and "swp:", the first seed of each derived address. -/
abbrev vaultTag : UInt32 := 0x3a746c76
abbrev swapTag : UInt32 := 0x3a707773

/-! Byte offsets into the account's data. Times are Unix seconds, amounts millionths of a USDC. -/
namespace Field
abbrev magic : UInt64 := 0
abbrev owner : UInt64 := 8
/-- All zero, which no one can sign for, when trading is off. -/
abbrev tradingKey : UInt64 := 40
abbrev expiresAt : UInt64 := 72
abbrev lossCap : UInt64 := 80
abbrev lossPerSecond : UInt64 := 88
abbrev volumeCap : UInt64 := 96
abbrev volumePerSecond : UInt64 := 104
abbrev lossLeft : UInt64 := 112
abbrev volumeLeft : UInt64 := 120
abbrev refilledAt : UInt64 := 128
/-- Signs to the exchange in the vault's place. It holds tokens only during a trade. -/
abbrev swapAuthority : UInt64 := 136
abbrev vaultBump : UInt64 := 168
abbrev swapBump : UInt64 := 176
/-- When the last USDC price used was published, then the same for each market. -/
abbrev usdcPricedAt : UInt64 := 184
abbrev marketsPricedAt : UInt64 := 192
end Field

/-- Where a field of `vault` is in memory. -/
@[inline] def field (vault : AccountView) (offset : UInt64) : Ptr :=
  vault.dataPtr + offset

/-- A vault this program made. Only this program can write to an account it owns. -/
@[noinline] def requireVault (vault : AccountView) (programId : Ptr) : SolanaM Unit := do
  requireOwner vault programId Error.notAVault
  SolanaM.require ((← vault.dataLen) == vaultSize) Error.notAVault
  SolanaM.require ((← vault.readDataU64 Field.magic) == vaultMagic) Error.notAVault

/-- `signer` signed, and is the key stored in `vault` at `offset`. -/
@[noinline] def requireAuthority (vault signer : AccountView) (offset : UInt64) : SolanaM Unit := do
  requireSigner signer Error.notAuthorized
  requireKey signer (field vault offset) Error.notAuthorized

/-- Turn trading off. -/
@[inline] def clearTradingKey (vault : AccountView) : SolanaM Unit := do
  vault.writeDataU64 Field.tradingKey 0
  vault.writeDataU64 (Field.tradingKey + 8) 0
  vault.writeDataU64 (Field.tradingKey + 16) 0
  vault.writeDataU64 (Field.tradingKey + 24) 0
  vault.writeDataU64 Field.expiresAt 0

/-- Solana's clock, in Unix seconds. -/
@[noinline] def unixTime : SolanaM UInt64 := do
  let clock ← stackAlloc 40
  SolanaM.require ((← getClock clock) == 0) Err.unsupportedSysvar
  loadU64 clock 32

end Vault
