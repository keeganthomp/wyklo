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

theorem unixTime_ok {s s' : SvmState} {now : UInt64} (h : unixTime s = .ok now s') : now = s.unixTimestamp := by
  unfold unixTime stackAlloc getClock at h
  step e h; cases e
  step e h
  obtain ⟨_, _, r, h⟩ := bind_ok h
  obtain ⟨zero, rfl⟩ := require_ok r
  unfold sysGetClock at e
  split at e
  · cases e; cases zero
  · split at e <;> cases e
    cases h
    exact SvmState.readU64_writeU64_same _ _ _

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

/-- `listing` is this program's entry for `mint`. -/
structure Listed (s : SvmState) (listing mint : AccountView) (programId : Ptr) : Prop where
  program : key s listing.ownerPtr = key s programId
  size : s.readU64 (listing + 80) = listingSize
  mint : key s (field listing ListingField.mint) = key s mint.keyPtr

theorem requireListing_reads {listing mint : AccountView} {programId : Ptr} :
    Reads (requireListing listing mint programId) fun s _ => Listed s listing mint programId := by
  unfold requireListing AccountView.dataLen
  refine Reads.imp (pubkeyEq_reads.bind fun _ => Reads.require.bind fun _ => Reads.load64.bind fun _ =>
    Reads.require.bind fun _ => pubkeyEq_reads.bind fun _ => Reads.require) ?_
  rintro s _ ⟨_, program, -, rfl, _, rfl, -, size, _, mint, rfl⟩
  exact ⟨program rfl, by simpa [ABI.accDataLenOffset] using size, mint rfl⟩

/-- `signer` signed, and is the key that can upgrade this program. `program` is the program's own account, and `code`
the one it names as holding its code. -/
structure Upgrader (s : SvmState) (signer program code : AccountView) (programId : Ptr) : Prop where
  signed : s.readU8 (signer + 1) ≠ 0
  self : key s program.keyPtr = key s programId
  codeOf : key s code.keyPtr = key s (field program 4)
  upgradable : s.readU8 (code + (88 + 12)) = 1
  authority : key s signer.keyPtr = key s (field code 13)

theorem requireUpgrader_reads {signer program code : AccountView} {programId : Ptr} :
    Reads (requireUpgrader signer program code programId) fun s _ => Upgrader s signer program code programId := by
  unfold requireUpgrader AccountView.readDataU8 AccountView.dataLen
  refine Reads.imp (isSigner_reads.bind fun _ => Reads.require.bind fun _ => pubkeyEq_reads.bind fun _ =>
    Reads.require.bind fun _ => Reads.load64.bind fun _ => Reads.require.bind fun _ => pubkeyEq_reads.bind fun _ =>
    Reads.require.bind fun _ => Reads.load64.bind fun _ => Reads.require.bind fun _ => Reads.load8.bind fun _ =>
    Reads.require.bind fun _ => pubkeyEq_reads.bind fun _ => Reads.require) ?_
  rintro s _ ⟨_, signed, -, rfl, _, program, -, rfl, _, rfl, -, -, _, code, -, rfl, _, rfl, -, -, _, rfl, -, upgradable,
    _, authority, rfl⟩
  exact ⟨signed rfl, program rfl, code rfl, by simpa [ABI.accDataOffset] using upgradable, authority rfl⟩

/-- `p` holds the address of the token program or of Token-2022. -/
def TokenProgram (s : SvmState) (p : Ptr) : Prop := key s p = tokenProgram ∨ key s p = token2022Program

theorem isTokenProgram_reads {p : Ptr} : Reads (isTokenProgram p) fun s known => known = true → TokenProgram s p := by
  unfold isTokenProgram
  refine ⟨fun h => ?_⟩
  step e h; obtain ⟨rfl, old⟩ := keyIs_reads.ok e
  split at h
  · cases h; exact ⟨rfl, fun _ => .inl (old (by assumption))⟩
  · obtain ⟨rfl, new⟩ := keyIs_reads.ok h; exact ⟨rfl, fun known => .inr (new known)⟩

/-- `acc` belongs to a token program and is long enough to be a token account. -/
structure TokenAccount (s : SvmState) (acc : AccountView) : Prop where
  program : TokenProgram s acc.ownerPtr
  size : TokenField.size ≤ s.readU64 (acc + 80)

theorem requireTokenAccount_reads {acc : AccountView} : Reads (requireTokenAccount acc) fun s _ =>
    TokenAccount s acc := by
  unfold requireTokenAccount AccountView.dataLen
  refine Reads.imp (isTokenProgram_reads.bind fun _ => Reads.require.bind fun _ => Reads.load64.bind fun _ =>
    Reads.require) ?_
  rintro s _ ⟨_, program, -, rfl, _, rfl, size⟩
  exact ⟨program rfl, by simpa [ABI.accDataLenOffset] using size⟩

/-- No one but `owner` can move, freeze or close the token account `acc`, going by the account itself. -/
structure SoleControl (s : SvmState) (acc owner : AccountView) : Prop extends TokenAccount s acc where
  owner : key s (field acc TokenField.owner) = key s owner.keyPtr
  initialized : s.readU8 (acc + (88 + TokenField.state)) = 1
  noDelegate : s.readU32 (acc + (88 + TokenField.delegateTag)) = 0
  noCloser : s.readU32 (acc + (88 + TokenField.closeAuthorityTag)) = 0

theorem requireSoleControl_reads {acc owner : AccountView} :
    Reads (requireSoleControl acc owner) fun s _ => SoleControl s acc owner := by
  unfold requireSoleControl AccountView.readDataU8 AccountView.readDataU32
  refine Reads.imp (requireTokenAccount_reads.bind fun _ => pubkeyEq_reads.bind fun _ => Reads.require.bind fun _ =>
    Reads.load8.bind fun _ => Reads.require.bind fun _ => Reads.load32.bind fun _ => Reads.require.bind fun _ =>
    Reads.load32.bind fun _ => Reads.require) ?_
  rintro s _ ⟨_, known, _, owner, -, rfl, _, rfl, -, state, _, rfl, -, delegate, _, rfl, closer⟩
  exact ⟨known, owner rfl, by simpa [ABI.accDataOffset] using state, by simpa [ABI.accDataOffset] using delegate,
    by simpa [ABI.accDataOffset] using closer⟩

/-- How much is in the token account `acc`: SOL if it is wrapped, its own count if not. -/
def balance (s : SvmState) (acc : AccountView) : UInt64 :=
  if s.readU32 (acc + (88 + TokenField.nativeTag)) == 1 then s.readU64 (acc + 72)
  else s.readU64 (acc + (88 + TokenField.amount))

theorem held_reads {acc : AccountView} : Reads (held acc) fun s units => units = balance s acc := by
  unfold held balance AccountView.lamports AccountView.readDataU64 AccountView.readDataU32
  refine ⟨fun h => ?_⟩
  step e h; cases e
  simp only [ABI.accDataOffset] at h
  split at h <;> rename_i native <;> cases h <;> simp [native, ABI.accLamportsOffset]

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
