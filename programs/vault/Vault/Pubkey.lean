import LeanSVM.CPI
import LeanSVM.Math

/-!
# Addresses known at compile time

`pubkey! "..."` turns a base58 address into the four words the program compares, so the source shows the same
address an explorer does. `pubkeys!` and `feeds!` choose one from a list by its number.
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

/-- The System program's address, which no one can sign for. -/
@[inline] def zeroKey : Key := ⟨0, 0, 0, 0⟩

private def base58 := "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
private def hex := "0123456789abcdef"

/-- The four little-endian words of a 32-byte big-endian number. -/
private def words (alphabet : String) (length : Nat → Bool) (text : TSyntax `str) :
    MacroM (Array (TSyntax `term)) := do
  let digits := text.getString.toList.map fun c => alphabet.toList.findIdx? (· == c)
  let some n := digits.foldlM (fun n digit => return n * alphabet.length + (← digit)) 0
    | Macro.throwErrorAt text "not a valid address"
  unless length digits.length && n < 2 ^ 256 do Macro.throwErrorAt text "not a 32-byte address"
  let byte i := n / 256 ^ (31 - i) % 256
  return #[0, 8, 16, 24].map fun start =>
    quote ((List.range 8).foldl (fun word i => word + byte (start + i) * 256 ^ i) 0)

private def pubkeyWords := words base58 fun n => 32 ≤ n && n ≤ 44
private def feedWords := words hex (· == 64)

macro "pubkey!" text:str : term => do `(Key.mk $(← pubkeyWords text)*)

/-- One of these keys, by number. -/
private def pick (number : TSyntax `term) (keys : Array (Array (TSyntax `term))) : MacroM (TSyntax `term) := do
  let numbered := keys.zipIdx
  numbered.foldrM (init := ← `(zeroKey)) fun (words, i) rest =>
    `(if $number == $(quote i) then Key.mk $words* else $rest)

macro "pubkeys!" number:ident "[" texts:str,* "]" : term => do pick number (← texts.getElems.mapM pubkeyWords)
macro "feeds!" number:ident "[" texts:str,* "]" : term => do pick number (← texts.getElems.mapM feedWords)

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
