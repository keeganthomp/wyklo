import Vault.Proofs.Steps
import Vault.Swap
import Vault.Owner

/-! # What each check guarantees once it has passed -/

namespace Vault

open LeanSVM

/-- The instruction's `i`th account. -/
def accountAt (mem : Memory) (s : SvmState) (i : UInt64) : AccountView :=
  mem + (s.readU32 (mem.table + i * 4 + 0)).toUInt64

theorem account_reads {mem : Memory} {i : UInt64} : Reads (mem.account i) fun s a => a = accountAt mem s i :=
  ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩

theorem isSigner_reads {acc : AccountView} : Reads acc.isSigner fun s b => b = true → s.readU8 (acc + 1) ≠ 0 :=
  ⟨fun h => by cases h; exact ⟨rfl, by simp [ABI.accIsSignerOffset]⟩⟩

/-- `signer` signed the instruction and is the key `vault` stores at `offset`, and `vault` belongs to this program. -/
structure SignedBy (s : SvmState) (vault signer : AccountView) (offset : UInt64) (programId : Ptr) : Prop where
  signed : s.readU8 (signer + 1) ≠ 0
  stored : key s signer.keyPtr = key s (field vault offset)
  program : key s vault.ownerPtr = key s programId
  size : s.readU64 (vault + 80) = vaultSize

theorem requireVault_reads {vault signer : AccountView} {offset : UInt64} {programId : Ptr} :
    Reads (requireVault vault signer offset programId) fun s _ => SignedBy s vault signer offset programId := by
  unfold requireVault AccountView.dataLen
  refine Reads.imp (pubkeyEq_reads.bind fun _ => Reads.require.bind fun _ => Reads.load64.bind fun _ =>
    Reads.require.bind fun _ => isSigner_reads.bind fun _ => Reads.require.bind fun _ => pubkeyEq_reads.bind fun _ =>
    Reads.require) ?_
  rintro s _ ⟨_, program, -, rfl, _, rfl, -, size, _, signed, -, rfl, _, stored, rfl⟩
  exact ⟨signed rfl, stored rfl, program rfl, by simpa [ABI.accDataLenOffset] using size⟩

/-- No one but `owner` can move, freeze or close the token account `acc`. -/
structure SoleControl (s : SvmState) (acc owner : AccountView) : Prop where
  program : key s acc.ownerPtr = tokenProgram
  size : s.readU64 (acc + 80) = TokenField.size
  owner : key s (field acc TokenField.owner) = key s owner.keyPtr
  initialized : s.readU8 (acc + (88 + TokenField.state)) = 1
  noDelegate : s.readU32 (acc + (88 + TokenField.delegateTag)) = 0
  noCloser : s.readU32 (acc + (88 + TokenField.closeAuthorityTag)) = 0

theorem requireSoleControl_reads {acc owner : AccountView} :
    Reads (requireSoleControl acc owner) fun s _ => SoleControl s acc owner := by
  unfold requireSoleControl AccountView.dataLen AccountView.readDataU8 AccountView.readDataU32
  refine Reads.imp (keyIs_reads.bind fun _ => Reads.require.bind fun _ => Reads.load64.bind fun _ =>
    Reads.require.bind fun _ => pubkeyEq_reads.bind fun _ => Reads.require.bind fun _ => Reads.load8.bind fun _ =>
    Reads.require.bind fun _ => Reads.load32.bind fun _ => Reads.require.bind fun _ => Reads.load32.bind fun _ =>
    Reads.require) ?_
  rintro s _ ⟨_, program, -, rfl, _, rfl, -, size, _, owner, -, rfl, _, rfl, -, state, _, rfl, -, delegate, _, rfl, closer⟩
  exact ⟨program rfl, by simpa [ABI.accDataLenOffset] using size, owner rfl, by simpa [ABI.accDataOffset] using state,
    by simpa [ABI.accDataOffset] using delegate, by simpa [ABI.accDataOffset] using closer⟩

/-- How much of `asset` is in the token account `acc`. -/
def balance (s : SvmState) (acc : AccountView) (asset : UInt64) : UInt64 :=
  if asset == wrappedSol then s.readU64 (acc + 72) else s.readU64 (acc + (88 + TokenField.amount))

theorem held_reads {acc : AccountView} {asset : UInt64} :
    Reads (held acc asset) fun s units => units = balance s acc asset := by
  unfold held balance AccountView.lamports AccountView.readDataU64
  split <;> exact ⟨fun h => by cases h; exact ⟨rfl, rfl⟩⟩

/-- The transaction calls `programId` itself, in the instruction now running. -/
structure CalledDirectly (s : SvmState) (instructions : AccountView) (programId : Ptr) : Prop where
  sysvar : key s instructions.keyPtr = instructionsSysvar
  program :
    let list := instructions.dataPtr
    let index := s.readU16 (list + (s.readU64 (instructions + 80) - 2))
    let start := list + (s.readU16 (list + (2 + index.toUInt64 * 2))).toUInt64
    key s (start + 2 + (s.readU16 (start + 0)).toUInt64 * 33) = key s programId

theorem requireDirectCall_reads {instructions : AccountView} {programId : Ptr} :
    Reads (requireDirectCall instructions programId) fun s _ => CalledDirectly s instructions programId := by
  unfold requireDirectCall AccountView.dataLen loadU16
  refine Reads.imp (keyIs_reads.bind fun _ => Reads.require.bind fun _ => Reads.load64.bind fun _ =>
    Reads.load16.bind fun _ => Reads.load16.bind fun _ => Reads.load16.bind fun _ => pubkeyEq_reads.bind fun _ =>
    Reads.require) ?_
  rintro s _ ⟨_, sysvar, -, rfl, _, rfl, _, rfl, _, rfl, _, rfl, _, program, rfl⟩
  exact ⟨sysvar rfl, program rfl⟩

end Vault
