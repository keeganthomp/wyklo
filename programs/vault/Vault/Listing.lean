import Vault.Call

/-!
# The list of tokens

Which tokens a vault trades is kept on chain, in one small account each, so that adding one does not change the
program. Only whoever can change the program can change the list, so it adds no one else to trust. The wait before a
listing counts is the program's own, so the only way around it is to change the program.

A listing pairs a token with the price it is valued by, and that price is how the vault spots a bad trade. So it has to
be a price for that very token.
-/

namespace Vault

open LeanSVM

abbrev listingSize : UInt64 := 80

/-! Byte offsets into a listing's data. -/
namespace ListingField
abbrev mint : UInt64 := 0
/-- Pyth's id for the price. All zero, which no price has, for a token that was taken off the list. -/
abbrev feed : UInt64 := 32
/-- Where the mint keeps how many shares a token stands for, or 0 if the price is for a token. -/
abbrev multiplier : UInt64 := 64
/-- When it can be traded from, in Unix seconds. -/
abbrev activeAt : UInt64 := 72
end ListingField

/-- `listing` is the listing of `mint`.

Only `list` writes one, and it creates each at an address derived from its mint, so a token has one at most. Anyone can
make a blank account for this program, but its token would be the System program, which is no mint. -/
@[noinline] def requireListing (listing mint : AccountView) (programId : Ptr) : SolanaM Unit := do
  SolanaM.require (← pubkeyEq listing.ownerPtr programId) Error.notListed
  SolanaM.require ((← listing.dataLen) == listingSize) Error.notListed
  SolanaM.require (← pubkeyEq (field listing ListingField.mint) mint.keyPtr) Error.notListed

/-- `signer` signed and can upgrade this program.

`program` is this program's own account, which names the one that holds its code. That starts with the slot it was
deployed in, then whether anyone can upgrade it, then who. -/
@[noinline] def requireUpgrader (signer program code : AccountView) (programId : Ptr) : SolanaM Unit := do
  SolanaM.require (← signer.isSigner) Error.notAuthorized
  SolanaM.require (← pubkeyEq program.keyPtr programId) Error.wrongAccounts
  SolanaM.require ((← program.dataLen) == 36) Error.wrongAccounts
  SolanaM.require (← pubkeyEq code.keyPtr (field program 4)) Error.wrongAccounts
  SolanaM.require (45 ≤ (← code.dataLen)) Error.wrongAccounts
  SolanaM.require ((← code.readDataU8 12) == 1) Error.notAuthorized
  SolanaM.require (← pubkeyEq signer.keyPtr (field code 13)) Error.notAuthorized

abbrev listAccounts : UInt64 := 6
abbrev listSize : UInt64 := 41

/-- Put a token on the list, or change its listing. Either way it cannot be traded until `listingDelay` has passed.
To take one off, list it again with a feed of zeros.

Accounts: whoever can upgrade this program (signer), this program, its code, listing (writable), mint, System program.
Data: tag, feed, where the mint keeps its multiplier. -/
@[noinline] def list (mem : Memory) (infos data programId : Ptr) : SolanaM Unit := do
  requireUpgrader (← mem.account 0) (← mem.account 1) (← mem.account 2) programId
  let listing ← mem.account 3
  let mint ← mem.account 4
  let now ← unixTime
  if !(← pubkeyEq listing.ownerPtr programId) then
    let seed := mem.data + 64
    storeU32 seed 0 0x7473696c -- "list"
    -- Only the first bump that works will do. With any other, a token could have a second listing.
    let _ ← CPI.writePdaSignerSeeds2 mem.seeds mint.keyPtr 32 seed 4
    SolanaM.require ((← tryFindProgramAddress mem.seeds 2 programId mem.program (seed + 4)) == 0) Error.wrongAddress
    let _ ← CPI.writePdaSignerSeeds2 mem.seeds mint.keyPtr 32 seed 5
    mem.create infos listing listingSize programId
    pubkeyCopy (field listing ListingField.mint) mint.keyPtr
  requireListing listing mint programId
  pubkeyCopy (field listing ListingField.feed) (data + 1)
  listing.writeDataU64 ListingField.multiplier (← loadU64 data 33)
  listing.writeDataU64 ListingField.activeAt (now + listingDelay)

end Vault
