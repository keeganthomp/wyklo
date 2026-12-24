import Kit

/-!
# Addresses known at compile time

`pubkey! "..."` turns a base58 address into the four words the program compares, so the source shows the same
address an explorer does. `feed! "..."` does the same for a price feed's hex id.
-/

namespace Vault

open LeanSVM Lean

/-- A 32-byte address as four little-endian words. -/
structure Key where
  w0 : UInt64
  w1 : UInt64
  w2 : UInt64
  w3 : UInt64
  deriving DecidableEq, Repr

private def digits (alphabet : String) (text : String) : Option Nat :=
  text.toList.foldlM (init := 0) fun n c => do
    let digit ← alphabet.toList.findIdx? (· == c)
    return n * alphabet.length + digit

/-- The four little-endian words of a 32-byte big-endian number. -/
private def words (n : Nat) : List Nat :=
  let byte i := n / 256 ^ (31 - i) % 256
  [0, 8, 16, 24].map fun start => (List.range 8).foldl (fun word i => word + byte (start + i) * 256 ^ i) 0

private def keyTerm (alphabet : String) (length : Nat → Bool) (text : TSyntax `str) : MacroM (TSyntax `term) := do
  let value := text.getString
  let some n := digits alphabet value | Macro.throwErrorAt text "not a valid address"
  unless length value.length && n < 2 ^ 256 do Macro.throwErrorAt text "not a 32-byte address"
  match words n with
  | [a, b, c, d] => `(Key.mk $(quote a) $(quote b) $(quote c) $(quote d))
  | _ => Macro.throwUnsupported

macro "pubkey!" text:str : term =>
  keyTerm "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz" (fun n => 32 ≤ n && n ≤ 44) text

macro "feed!" text:str : term => keyTerm "0123456789abcdef" (· == 64) text

/-- The 32 bytes at `p` are `k`. -/
@[inline] def keyIs (p : Ptr) (k : Key) : SolanaM Bool := do
  if (← loadU64 p 0) != k.w0 then return false
  if (← loadU64 p 8) != k.w1 then return false
  if (← loadU64 p 16) != k.w2 then return false
  return (← loadU64 p 24) == k.w3

@[inline] def writeKey (p : Ptr) (k : Key) : SolanaM Unit := do
  storeU64 p 0 k.w0
  storeU64 p 8 k.w1
  storeU64 p 16 k.w2
  storeU64 p 24 k.w3

-- The same words lean-svm pins for the token program.
#guard pubkey! "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ==
  ⟨CPI.TOKEN_PROG_W0, CPI.TOKEN_PROG_W1, CPI.TOKEN_PROG_W2, CPI.TOKEN_PROG_W3⟩

end Vault
