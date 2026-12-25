import Vault.Proofs.Inside

/-! # Numbers and addresses as bytes, which is how a call to another program carries them -/

namespace Vault

open LeanSVM

/-- A number's 8 bytes, lowest first. -/
def littleEndian (v : UInt64) : List UInt8 :=
  [0, 8, 16, 24, 32, 40, 48, 56].map fun (shift : UInt64) => (v >>> shift).toUInt8

/-- The same for a number of 4 bytes. -/
def half (v : UInt32) : List UInt8 := [0, 8, 16, 24].map fun (shift : UInt32) => (v >>> shift).toUInt8

/-- Compare two bytes bit by bit. -/
local macro "bits" : tactic => `(tactic| (
  apply UInt8.toBitVec_inj.mp
  apply BitVec.eq_of_getLsbD_eq
  refine fun i hi => ?_
  obtain h | h | h | h | h | h | h | h :
    i = 0 ∨ i = 1 ∨ i = 2 ∨ i = 3 ∨ i = 4 ∨ i = 5 ∨ i = 6 ∨ i = 7 := by omega
  all_goals simp [h]))

private theorem halves (lo hi : UInt32) : littleEndian (lo.toUInt64 ||| (hi.toUInt64 <<< 32)) = half lo ++ half hi := by
  simp only [littleEndian, half, List.map_cons, List.map_nil, List.cons_append, List.nil_append, List.cons.injEq,
      and_true]
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩ <;> bits

private theorem half_of (b₀ b₁ b₂ b₃ : UInt8) :
    half (b₀.toUInt32 ||| (b₁.toUInt32 <<< 8) ||| (b₂.toUInt32 <<< 16) ||| (b₃.toUInt32 <<< 24)) = [b₀, b₁, b₂, b₃] :=
        by
  simp only [half, List.map_cons, List.map_nil, List.cons.injEq, and_true]
  refine ⟨?_, ?_, ?_, ?_⟩ <;> bits

theorem number_bytes {s : SvmState} {p : Ptr} : memReadBytes s.mem p 8 = littleEndian (s.readU64 p) := by
  have at_ : ∀ a b : UInt64, p + a + b = p + (a + b) := fun a b => UInt64.add_assoc p a b
  unfold SvmState.readU64 SvmState.readU32
  simp only [halves, half_of, memReadBytes, at_, UInt64.reduceAdd, List.cons_append, List.nil_append]

theorem half_bytes {s : SvmState} {p : Ptr} : memReadBytes s.mem p 4 = half (s.readU32 p) := by
  have at_ : ∀ a b : UInt64, p + a + b = p + (a + b) := fun a b => UInt64.add_assoc p a b
  unfold SvmState.readU32
  simp only [half_of, memReadBytes, at_, UInt64.reduceAdd]

theorem bytes_append {m : UInt64 → UInt8} : ∀ {n k : Nat} {p : Ptr},
    memReadBytes m p (n + k) = memReadBytes m p n ++ memReadBytes m (p + .ofNat n) k
  | 0, k, p => by simp [memReadBytes]
  | n + 1, k, p => by
    rw [Nat.add_right_comm, memReadBytes, memReadBytes, bytes_append, List.cons_append, UInt64.add_assoc]
    congr 4
    rw [Nat.add_comm n 1, UInt64.ofNat_add]; rfl

/-- An address's 32 bytes. -/
def Key.bytes (k : Key) : List UInt8 := littleEndian k.w0 ++ littleEndian k.w1 ++ littleEndian k.w2 ++ littleEndian k.w3

theorem key_bytes {s : SvmState} {p : Ptr} : memReadBytes s.mem p 32 = (key s p).bytes := by
  rw [show 32 = 8 + 8 + 8 + 8 from rfl, bytes_append, bytes_append, bytes_append]
  simp only [number_bytes]; rfl

end Vault
