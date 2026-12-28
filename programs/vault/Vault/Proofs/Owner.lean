import Vault.Proofs.Checks
import Vault.Proofs.Limits
import Vault

/-!
# What the owner can do, and no one else

Each theorem takes an instruction that succeeded, from anyone and with any accounts, and says who must have signed it
and where the money went.
-/

namespace Vault

open LeanSVM

/-! ## Withdrawing -/

/-- **Money only leaves for the owner.** A withdrawal was signed by the owner, shown to them as the transaction's own
instruction, and paid into a token account they hold. The vault signed for it to a token program and nothing else. -/
theorem withdraw_ok {mem : Memory} {infos data programId : Ptr} {count : UInt64} {s s' : SvmState} {u : Unit}
    (h : withdraw mem infos data programId count s = .ok u s') :
    let owner := accountAt mem s 0
    s.readU8 (owner + 1) ≠ 0 ∧ CalledDirectly s (accountAt mem s 2) programId ∧
    key s (field (accountAt mem s 5) TokenField.owner) = key s owner.keyPtr ∧
    TokenProgram s (accountAt mem s 6).keyPtr := by
  unfold withdraw at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, direct⟩ := requireDirectCall_reads.ok e
  step e h; obtain ⟨rfl, signed⟩ := isSigner_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, program⟩ := isTokenProgram_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  iterate 3
    step e h; cases e
    step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; obtain ⟨rfl, paid⟩ := pubkeyEq_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  exact ⟨signed rfl, direct, paid rfl, program rfl⟩

/-! ## Trading keys -/

/-- **Turning trading off** takes the owner's signature or the trading key's, and leaves no key. -/
theorem revoke_ok {mem : Memory} {programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : revoke mem programId s = .ok u s') (hm : InMemory (accountAt mem s 1)) :
    let vault := accountAt mem s 1
    (SignedBy s vault (accountAt mem s 0) Field.owner programId ∨
      SignedBy s vault (accountAt mem s 0) Field.tradingKey programId) ∧
    key s' (field vault Field.tradingKey) = zeroKey := by
  unfold revoke AccountView.dataLen at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; obtain ⟨rfl, -⟩ := pubkeyEq_reads.ok e
  step e h; obtain ⟨rfl, signed⟩ := requireVault_reads.ok e
  refine ⟨?_, key_writeKey (by unfold InMemory at hm; apart) h⟩
  split at signed
  · exact .inl signed
  · exact .inr signed

/-- **Letting a key trade** takes the owner's signature on an instruction their wallet showed. The key is not the
owner's own, its limits are no higher than the program's ceilings, and they start full. `opened` is the moment after
the vault was created if there was none, and the start if there was one. -/
theorem approve_ok {mem : Memory} {infos data programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : approve mem infos data programId s = .ok u s') (hm : InMemory (accountAt mem s 1)) :
    let owner := accountAt mem s 0
    let vault := accountAt mem s 1
    CalledDirectly s (accountAt mem s 2) programId ∧
    ∃ opened, (key s vault.ownerPtr = key s programId → opened = s) ∧
      SignedBy opened vault owner Field.owner programId ∧
      key opened (data + 1) ≠ key opened owner.keyPtr ∧
      let limits := ledger vault s'
      limits.lossCap ≤ maxLossCap.toNat ∧ limits.volumeCap ≤ maxVolumeCap.toNat ∧
      limits.lossLeft = limits.lossCap ∧ limits.volumeLeft = limits.volumeCap := by
  unfold approve AccountView.writeDataU64 at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, direct⟩ := requireDirectCall_reads.ok e
  step e h; have ours := pubkeyEq_same e; obtain ⟨rfl, -⟩ := pubkeyEq_reads.ok e
  split at h
  case' isTrue new => iterate 5 step _e h
  case' isFalse new => skip
  all_goals
    step e h; obtain ⟨rfl, signed⟩ := requireVault_reads.ok e
    step e h; have same := pubkeyEq_same e; obtain ⟨rfl, -⟩ := pubkeyEq_reads.ok e
    step e h; obtain ⟨other, rfl⟩ := require_ok e
    step _e h
    step e h; cases e
    step e h; obtain ⟨-, rfl⟩ := require_ok e
    step e h; cases e
    step e h; cases e
    step e h; obtain ⟨caps, rfl⟩ := require_ok e
    step _e h
    iterate 5 step e h; cases e
    cases h
    simp only [Bool.and_eq_true, decide_eq_true_eq, UInt64.le_iff_toNat_le] at caps
    refine ⟨direct, _, fun k => by simp_all [ours k], signed, fun k => by simp [same k] at other, ?_⟩
    unfold InMemory at hm
    simp (disch := apart) only [ledger, ABI.accDataOffset, SvmState.readU64_writeU64_disjoint, SvmState.readU64_writeU64_same]
    exact ⟨caps.1, caps.2, trivial, trivial⟩

/-! ## Closing -/

/-- **Closing** takes the owner's signature on an instruction their wallet showed. All the vault's SOL goes to them,
and the account goes back to the System program, empty. -/
theorem close_ok {mem : Memory} {programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : close mem programId s = .ok u s') :
    let owner := accountAt mem s 0
    let vault := accountAt mem s 1
    CalledDirectly s (accountAt mem s 2) programId ∧ SignedBy s vault owner Field.owner programId ∧
    (InMemory owner → InMemory vault → owner.toNat + 88 ≤ vault.toNat ∨ vault.toNat + 88 ≤ owner.toNat →
      s'.readU64 (owner + 72) = s.readU64 (owner + 72) + s.readU64 (vault + 72) ∧
      s'.readU64 (vault + 72) = 0 ∧ s'.readU64 (vault + 80) = 0 ∧ key s' vault.ownerPtr = zeroKey) := by
  unfold close AccountView.setLamports AccountView.lamports storeU64 at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, direct⟩ := requireDirectCall_reads.ok e
  step e h; obtain ⟨rfl, signed⟩ := requireVault_reads.ok e
  iterate 5 step e h; cases e
  refine ⟨direct, signed, fun ho hv distinct => ?_⟩
  unfold InMemory at ho hv
  have returned := key_writeKey (by apart) h
  unfold writeKey storeU64 at h
  iterate 3 step e h; cases e
  cases h
  refine ⟨?_, ?_, ?_, returned⟩ <;>
    simp (disch := apart) only [AccountView.ownerPtr, ABI.accOwnerOffset, ABI.accLamportsOffset, ABI.accDataLenOffset,
      SvmState.readU64_writeU64_disjoint, SvmState.readU64_writeU64_same]

/-! ## The list of tokens -/

/-- **Listing a token** takes the signature of whoever can upgrade the program, and it cannot be traded until the wait
is over. The listing stays the one for its mint. `timed` is the moment after reading the clock. `opened` is the moment
after the listing was created if there was none, and `timed` if there was one. -/
theorem list_ok {mem : Memory} {infos data programId : Ptr} {s s' : SvmState} {u : Unit}
    (h : list mem infos data programId s = .ok u s') (hm : InMemory (accountAt mem s 3)) :
    Upgrader s (accountAt mem s 0) (accountAt mem s 1) (accountAt mem s 2) programId ∧
    let listing := accountAt mem s 3
    ∃ timed opened, unixTime s = .ok s.unixTimestamp timed ∧
      (key timed listing.ownerPtr = key timed programId → opened = timed) ∧
      Listed opened listing (accountAt mem s 4) programId ∧
      key s' (field listing ListingField.mint) = key opened (field listing ListingField.mint) ∧
      s'.readU64 (listing + (88 + ListingField.activeAt)) = s.unixTimestamp + listingDelay := by
  unfold list AccountView.writeDataU64 at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, upgrader⟩ := requireUpgrader_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step clock h; obtain rfl := unixTime_ok clock
  step e h; have ours := pubkeyEq_same e; obtain ⟨rfl, -⟩ := pubkeyEq_reads.ok e
  refine ⟨upgrader, ?_⟩
  split at h
  case' isTrue new => iterate 7 step _e h
  case' isFalse new => skip
  all_goals
    step e h; obtain ⟨rfl, listed⟩ := requireListing_reads.ok e
    step copy h
    unfold pubkeyCopy at copy
    iterate 7 step e copy; cases e
    cases copy
    iterate 2 step e h; cases e
    cases h
    refine ⟨_, _, clock, ?_, listed, ?_⟩
    · exact fun k => by simp_all [ours k]
    unfold InMemory at hm
    simp (disch := apart) only [key, ABI.accDataOffset, SvmState.readU64_writeU64_disjoint,
      SvmState.readU64_writeU64_same, and_self]

/-! ## Nothing else -/

/-- **There is no other way in.** If the program succeeded, one of its six instructions did. -/
theorem entrypoint_ok {mem : Memory} {s s' : SvmState} {u : Unit} (h : entrypoint mem s = .ok u s') :
    ∃ start, ∃ infos data len count : UInt64,
      (swap mem infos data len count start = .ok () s' ∧ swapAccounts < count ∧ swapSize < len) ∨
      (approve mem infos data (data + len) start = .ok () s' ∧ count = approveAccounts ∧ len = approveSize) ∨
      (revoke mem (data + len) start = .ok () s' ∧ count = revokeAccounts ∧ len = revokeSize) ∨
      (withdraw mem infos data (data + len) count start = .ok () s' ∧ withdrawAccounts ≤ count ∧ len = withdrawSize) ∨
      (close mem (data + len) start = .ok () s' ∧ count = closeAccounts ∧ len = closeSize) ∨
      (list mem infos data (data + len) start = .ok () s' ∧ count = listAccounts ∧ len = listSize) := by
  unfold entrypoint requireShape at h
  step e h
  step e h
  step e h
  step e h
  step e h
  step e h
  split at h
  · step e h; obtain ⟨a, rfl⟩ := require_ok e
    step e h; obtain ⟨b, rfl⟩ := require_ok e
    exact ⟨_, _, _, _, _, .inl ⟨h, of_decide_eq_true a, of_decide_eq_true b⟩⟩
  split at h
  · step e h; step r e; obtain ⟨a, rfl⟩ := require_ok r; obtain ⟨b, rfl⟩ := require_ok e
    exact ⟨_, _, _, _, _, .inr <| .inl ⟨h, beq_iff_eq.mp a, beq_iff_eq.mp b⟩⟩
  split at h
  · step e h; step r e; obtain ⟨a, rfl⟩ := require_ok r; obtain ⟨b, rfl⟩ := require_ok e
    exact ⟨_, 0, _, _, _, .inr <| .inr <| .inl ⟨h, beq_iff_eq.mp a, beq_iff_eq.mp b⟩⟩
  split at h
  · step e h; obtain ⟨a, rfl⟩ := require_ok e
    step e h; obtain ⟨b, rfl⟩ := require_ok e
    exact ⟨_, _, _, _, _, .inr <| .inr <| .inr <| .inl ⟨h, of_decide_eq_true a, beq_iff_eq.mp b⟩⟩
  split at h
  · step e h; step r e; obtain ⟨a, rfl⟩ := require_ok r; obtain ⟨b, rfl⟩ := require_ok e
    exact ⟨_, 0, _, _, _, .inr <| .inr <| .inr <| .inr <| .inl ⟨h, beq_iff_eq.mp a, beq_iff_eq.mp b⟩⟩
  split at h
  · step e h; step r e; obtain ⟨a, rfl⟩ := require_ok r; obtain ⟨b, rfl⟩ := require_ok e
    exact ⟨_, _, _, _, _, .inr <| .inr <| .inr <| .inr <| .inr ⟨h, beq_iff_eq.mp a, beq_iff_eq.mp b⟩⟩
  · cases h

end Vault
