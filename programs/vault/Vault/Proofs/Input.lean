import LeanSVM.Verify.Memory
import Vault.Proofs.Checks

/-!
# What Solana hands the program

Where an instruction's accounts and data are in memory when the program starts. This is Solana's side of the bargain,
and the proofs about memory assume it. They assume nothing about what the accounts hold or who chose them.
-/

namespace Vault

open LeanSVM

/-- Where Solana puts the instruction. -/
abbrev inputStart : Ptr := 0x400000000
/-- The program's own 32 KB of scratch space. -/
notation "heapStart" => (0x300000000 : Nat)
/-- The stack grows down from here. -/
notation "stackTop" => (0x200001000 : Nat)

/-- How long `acc`'s data is. -/
def size (s : SvmState) (acc : AccountView) : Nat := (s.readU64 (acc + 80)).toNat

/-- Solana's account of the transaction's instructions is as Solana describes it: where the list says that the running
instruction starts, there are its accounts and its program, all inside the account. -/
structure WellFormed (s : SvmState) (instructions : AccountView) : Prop where
  index : 2 ≤ size s instructions
  start : 4 + (s.readU16 (instructions.dataPtr + (s.readU64 (instructions + 80) - 2))).toNat * 2 ≤ size s instructions
  program :
    let index := s.readU16 (instructions.dataPtr + (s.readU64 (instructions + 80) - 2))
    let start := s.readU16 (instructions.dataPtr + (2 + index.toUInt64 * 2))
    let accounts := s.readU16 (instructions.dataPtr + start.toUInt64)
    start.toNat + 2 + accounts.toNat * 33 + 32 ≤ size s instructions

/-- An instruction in memory: entry `i` of its accounts starts at `slot i`, and its data follows the last. An account
passed twice has its details in the first entry only. -/
structure Input where
  start : SvmState
  slot : Nat → Ptr

/-- A byte of `acc`'s owner, length or data. -/
def Stored (s : SvmState) (acc : AccountView) (x : UInt64) : Prop :=
  acc.toNat + 40 ≤ x.toNat ∧ x.toNat < acc.toNat + 72 ∨ acc.toNat + 80 ≤ x.toNat ∧ x.toNat < acc.toNat + 88 + size s acc

namespace Input

def count (input : Input) : Nat := (input.start.readU64 inputStart).toNat
def marker (input : Input) (i : Nat) : UInt8 := input.start.readU8 (input.slot i)
/-- Entry `i` has an account's details, and is not a reference to an earlier one. -/
def First (input : Input) (i : Nat) : Prop := input.marker i = ABI.nonDupMarker
/-- `acc` is where one of the accounts is. -/
def Has (input : Input) (acc : AccountView) : Prop := ∃ i < input.count, input.First i ∧ acc = input.slot i
/-- Where the details of entry `i`'s account are. -/
def account (input : Input) (i : Nat) : AccountView :=
  if input.marker i = ABI.nonDupMarker then input.slot i else input.slot (input.marker i).toNat
/-- Where the instruction's data ends, and this program's address starts. -/
def dataSize (input : Input) : Nat := (input.start.readU64 (input.slot input.count)).toNat
def finish (input : Input) : Nat := (input.slot input.count).toNat + 8 + input.dataSize + 32

/-- An account's data, and the room for 10 KB more that Solana leaves after it, take up this much. -/
def room (input : Input) (acc : AccountView) : Nat := size input.start acc + 10240

/-- Solana's layout, and that a program called leaves every account that fits in the room it was given still fitting. -/
structure Laid (input : Input) : Prop where
  stack : input.start.stackSp.toNat = stackTop
  first : input.slot 0 = inputStart + 8
  account : ∀ i < input.count, input.First i →
    (input.slot (i + 1)).toNat = (input.slot i).toNat + (size input.start (input.slot i) + 10343) / 8 * 8
  again : ∀ i < input.count, ¬ input.First i →
    (input.slot (i + 1)).toNat = (input.slot i).toNat + 8 ∧
    (input.marker i).toNat < i ∧ input.First (input.marker i).toNat
  distinct : ∀ {a b}, input.Has a → input.Has b → key input.start a.keyPtr = key input.start b.keyPtr → a = b
  fits : input.finish ≤ 0x500000000
  instructions : ∀ {acc}, input.Has acc → key input.start acc.keyPtr = instructionsSysvar → WellFormed input.start acc
  grows : ∀ {mem inv info acc}, (input.start.cpiHandler mem inv).1 = 0 → info ∈ inv.infos → input.Has acc →
    info.lamportsPtr = acc + 72 →
    (memReadU64 mem (info.infoPtr + 16)).toNat ≤ input.room acc → (memReadU64 mem (acc + 80)).toNat ≤ input.room acc →
    (memReadU64 (input.start.cpiHandler mem inv).2 (info.infoPtr + 16)).toNat ≤ input.room acc ∧
    (memReadU64 (input.start.cpiHandler mem inv).2 (acc + 80)).toNat ≤ input.room acc

/-- No program called writes to an account that belongs to `program`. Solana lets only the program itself do that, and
never runs it again inside a call that it made. -/
def Guarded (input : Input) (program : Key) : Prop :=
  ∀ {s : SvmState} {inv acc x}, input.Has acc → key s acc.ownerPtr = program → Stored s acc x →
    (input.start.cpiHandler s.mem inv).2 x = s.mem x

variable {input : Input}

theorem Laid.step (laid : input.Laid) {i : Nat} (h : i < input.count) :
    (input.slot i).toNat + 8 ≤ (input.slot (i + 1)).toNat := by
  by_cases f : input.First i
  · rw [laid.account i h f]; omega
  · rw [(laid.again i h f).1]; exact Nat.le_refl _

theorem Laid.mono (laid : input.Laid) {i j : Nat} (h : i ≤ j) (hj : j ≤ input.count) :
    (input.slot i).toNat ≤ (input.slot j).toNat := by
  induction j with
  | zero => obtain rfl : i = 0 := by omega
            exact Nat.le_refl _
  | succ j ih =>
    rcases Nat.lt_or_ge i (j + 1) with l | l
    · have := ih (by omega) (by omega); have := laid.step (i := j) (by omega); omega
    · obtain rfl : i = j + 1 := by omega
      exact Nat.le_refl _

theorem Laid.low (laid : input.Laid) {i : Nat} (h : i ≤ input.count) : 0x400000008 ≤ (input.slot i).toNat := by
  have := laid.mono (Nat.zero_le i) h
  rw [laid.first] at this
  exact this

/-- An account, its data and the room after it end before the instruction's data. -/
theorem Laid.before (laid : input.Laid) {acc : AccountView} (h : input.Has acc) :
    acc.toNat + 88 + input.room acc ≤ (input.slot input.count).toNat := by
  obtain ⟨i, hi, f, rfl⟩ := h
  have a := laid.account i hi f
  have b := laid.mono (i := i + 1) (j := input.count) hi (Nat.le_refl _)
  unfold room
  omega

theorem Laid.bounds (laid : input.Laid) {acc : AccountView} (h : input.Has acc) :
    0x400000008 ≤ acc.toNat ∧ acc.toNat + 88 + input.room acc ≤ 0x500000000 := by
  have a := laid.before h
  have b := laid.fits
  unfold finish at b
  obtain ⟨i, hi, -, rfl⟩ := h
  exact ⟨laid.low (by omega), by omega⟩

/-- Two accounts never share memory. -/
theorem Laid.apart (laid : input.Laid) {a b : AccountView} (ha : input.Has a) (hb : input.Has b) (ne : a ≠ b) :
    a.toNat + 88 + input.room a ≤ b.toNat ∨ b.toNat + 88 + input.room b ≤ a.toNat := by
  unfold room
  obtain ⟨i, hi, fi, rfl⟩ := ha
  obtain ⟨j, hj, fj, rfl⟩ := hb
  have ai := laid.account i hi fi
  have aj := laid.account j hj fj
  rcases Nat.lt_trichotomy i j with l | rfl | l
  · have := laid.mono (i := i + 1) (j := j) l (by omega); exact .inl (by omega)
  · exact absurd rfl ne
  · have := laid.mono (i := j + 1) (j := i) l (by omega); exact .inr (by omega)

theorem Laid.has (laid : input.Laid) {i : Nat} (h : i < input.count) : input.Has (input.account i) := by
  unfold Input.account
  split
  · exact ⟨i, h, by assumption, rfl⟩
  · rename_i f
    obtain ⟨-, lt, first⟩ := laid.again i h f
    exact ⟨_, by omega, first, rfl⟩

end Input

end Vault
