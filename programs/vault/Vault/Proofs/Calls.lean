import Vault.Proofs.Checks

/-!
# What the vault asks other programs to do

lean-svm's model of Solana keeps a record of every call an instruction makes. The program called is modelled as
one that may do anything Solana allows, so what is proven here holds however an exchange behaves.
-/

namespace Vault

open LeanSVM

/-- If `m` succeeds, it made exactly `n` calls. -/
structure Calls {α : Type} (m : SolanaM α) (n : Nat) : Prop where
  ok : ∀ {s s' a}, m s = .ok a s' → ∃ calls, s'.cpiCalls = s.cpiCalls ++ calls ∧ calls.length = n

theorem Calls.quiet {α : Type} {m : SolanaM α} (h : ∀ {s s' a}, m s = .ok a s' → s'.cpiCalls = s.cpiCalls) : Calls m 0 :=
  ⟨fun e => ⟨[], by rw [h e, List.append_nil], rfl⟩⟩

theorem Calls.none {α : Type} {m : SolanaM α} (h : Calls m 0) {s s' : SvmState} {a : α} (e : m s = .ok a s') :
    s'.cpiCalls = s.cpiCalls := by
  obtain ⟨calls, e, z⟩ := h.ok e
  rw [e, List.eq_nil_of_length_eq_zero z, List.append_nil]

theorem Calls.bind {α β : Type} {m : SolanaM α} {f : α → SolanaM β} {n k : Nat} (hm : Calls m n)
    (hf : ∀ a, Calls (f a) k) : Calls (m >>= f) (n + k) := by
  refine ⟨fun h => ?_⟩
  obtain ⟨a, _, e, h⟩ := bind_ok h
  obtain ⟨c, e, rfl⟩ := hm.ok e
  obtain ⟨d, h, rfl⟩ := (hf a).ok h
  exact ⟨c ++ d, by rw [h, e, List.append_assoc], List.length_append⟩

theorem Calls.after {α β : Type} {m : SolanaM α} {f : α → SolanaM β} {n : Nat} (hm : Calls m 0)
    (hf : ∀ a, Calls (f a) n) : Calls (m >>= f) n := by have := hm.bind hf; rwa [Nat.zero_add] at this

theorem Calls.reads {α : Type} {m : SolanaM α} {P : SvmState → α → Prop} (h : Reads m P) : Calls m 0 :=
  Calls.quiet fun e => by rw [(h.ok e).1]

theorem Calls.store8 {p : Ptr} {v : UInt8} : Calls (rawStoreU8 p v) 0 := Calls.quiet fun h => by cases h; rfl
theorem Calls.store32 {p : Ptr} {v : UInt32} : Calls (rawStoreU32 p v) 0 := Calls.quiet fun h => by cases h; rfl
theorem Calls.store64 {p : Ptr} {v : UInt64} : Calls (rawStoreU64 p v) 0 := Calls.quiet fun h => by cases h; rfl
theorem Calls.stack {n : UInt64} : Calls (rawStackAlloc n) 0 := Calls.quiet fun h => by cases h; rfl

theorem Calls.sha256 {a b c : UInt64} : Calls (sysSha256 a b c) 0 := Calls.quiet fun h => by
  unfold sysSha256 at h
  split at h <;> cases h
  rfl

theorem Calls.clock {p : Ptr} : Calls (sysGetClock p) 0 := Calls.quiet fun h => by
  unfold sysGetClock at h
  split at h
  · cases h; rfl
  · split at h <;> cases h
    rfl

/-- Show that a step makes no calls by going through everything in it. -/
macro "quiet" : tactic => `(tactic| (
  repeat' first
    | with_reducible exact Calls.reads Reads.pure
    | with_reducible exact Calls.reads Reads.require
    | with_reducible exact Calls.reads Reads.load8
    | with_reducible exact Calls.reads Reads.load16
    | with_reducible exact Calls.reads Reads.load32
    | with_reducible exact Calls.reads Reads.load64
    | with_reducible exact Calls.reads pubkeyEq_reads
    | with_reducible exact Calls.reads keyIs_reads
    | with_reducible exact Calls.store8
    | with_reducible exact Calls.store32
    | with_reducible exact Calls.store64
    | with_reducible exact Calls.stack
    | with_reducible exact Calls.sha256
    | with_reducible exact Calls.clock
    | with_reducible refine Calls.after ?_ fun _ => ?_
    | split))

theorem pubkeyCopy_quiet {p q : Ptr} : Calls (pubkeyCopy p q) 0 := by unfold pubkeyCopy; quiet
theorem writeKey_quiet {p : Ptr} {k : Key} : Calls (writeKey p k) 0 := by unfold writeKey storeU64; quiet
theorem unixTime_quiet : Calls unixTime 0 := by unfold unixTime stackAlloc getClock loadU64; quiet

theorem requireAssociated_quiet {acc owner : AccountView} {asset : UInt64} {bump : UInt8} :
    Calls (requireAssociated acc owner asset bump) 0 := by
  unfold requireAssociated stackAlloc storeU8 storeU32 storeU64 sha256
  repeat' first
    | with_reducible exact pubkeyCopy_quiet
    | with_reducible exact writeKey_quiet
    | with_reducible refine Calls.after ?_ fun _ => ?_
  all_goals quiet

theorem readPrice_quiet {vault update : AccountView} {asset now : UInt64} {highest : Bool} :
    Calls (readPrice vault update asset now highest) 0 := by
  unfold readPrice AccountView.dataLen AccountView.readDataU8 AccountView.readDataU32 AccountView.readDataU64 loadU32
    storeU32
  quiet

theorem pass_quiet {mem : Memory} {infos : Ptr} {i : UInt64} {acc : AccountView} {writable signer : UInt8} :
    Calls (mem.pass infos i acc writable signer) 0 := by
  unfold Memory.pass CPI.writeMeta CPI.writeAccountInfo AccountView.dataLen storeU8 storeU64
  quiet

theorem signAsVault_quiet {mem : Memory} {owner bump : Ptr} : Calls (mem.signAsVault owner bump) 0 := by
  unfold Memory.signAsVault CPI.writePdaSignerSeeds2 storeU64
  quiet

theorem writeInstruction_quiet {a b c d e f : UInt64} : Calls (CPI.writeInstruction a b c d e f) 0 := by
  unfold CPI.writeInstruction storeU64
  quiet

/-- Every account that `call` marks as a signer had signed for the vault already, when `s` made it. The vault added no
signature of its own, so nothing that needs the vault's can happen in it. -/
def Unsigned (s : SvmState) (call : CpiCall) : Prop :=
  ∀ account ∈ call.accounts, account.2.2 = true →
    ∃ info p, memReadBytes s.mem p 32 = account.1 ∧ memEq32 s.mem info.keyPtr p = true ∧
      (cpiCallerPrivileges s.callerSlotPrivileges s.mem info).1 = true

private theorem already_signed {mem : UInt64 → UInt8} {inv : CpiInvocation} {m : CpiAccountMeta}
    (unsigned : inv.seedsLen = 0) (valid : cpiPrivilegesValid mem inv = true)
    (hm : m ∈ decodeCpiMetas mem inv.metasPtr inv.metasLen.toNat) (signer : m.isSigner = true) :
    ∃ info, memEq32 mem info.keyPtr m.pubkeyPtr = true ∧
      (cpiCallerPrivileges inv.callerSlotPrivileges mem info).1 = true := by
  have seeds : ∀ p, cpiSignedBySeeds mem inv.callerProgramId p inv.seedsPtr inv.seedsLen = false := by
    simp [cpiSignedBySeeds, unsigned]
  unfold cpiPrivilegesValid at valid
  split at valid
  · cases valid
  · split at valid
    · cases valid
    · split at valid
      · rename_i none; rw [beq_iff_eq] at none; rw [none] at hm; cases hm
      · split at valid
        · cases valid
        · have valid := List.all_eq_true.mp valid m hm
          simp only [seeds, signer] at valid
          split at valid
          · split at valid
            · cases valid
            · rename_i info found
              have same := List.find?_some found
              exact ⟨info, same, by simp_all⟩
          · split at valid
            · cases valid
            · rename_i slot found
              have same := List.find?_some found
              exact ⟨slot.info, same, by simp_all⟩

theorem invoke_calls {mem : Memory} {infos : Ptr} {count signers : UInt64} {s s' : SvmState} {u : Unit}
    (h : mem.invoke infos count signers s = .ok u s') :
    ∃ call, s'.cpiCalls = s.cpiCalls ++ [call] ∧ (signers = 0 → Unsigned s call) := by
  obtain ⟨rc, s₁, e, h⟩ := bind_ok h
  obtain ⟨-, rfl⟩ := require_ok h
  unfold sysInvokeSignedC at e
  split at e
  · cases e
  · dsimp only at e
    split at e
    · cases e
    · rename_i valid
      repeat (split at e; · cases e)
      cases e
      refine ⟨_, rfl, ?_⟩
      rintro rfl
      intro account mem sign
      simp only [cpiCallOf, List.mem_map] at mem
      obtain ⟨m, hm, rfl⟩ := mem
      simp only [Bool.or_eq_true, Bool.not_eq_true', not_or, Bool.not_eq_false] at valid
      obtain ⟨info, same, signed⟩ := already_signed rfl valid.1 hm sign
      exact ⟨info, _, rfl, same, signed⟩

theorem call_calls {mem : Memory} {infos program : Ptr} {count data len : UInt64} :
    Calls (mem.call infos program count data len) 1 := by
  refine Calls.after writeInstruction_quiet fun _ => ⟨fun h => ?_⟩
  obtain ⟨c, h, -⟩ := invoke_calls h
  exact ⟨[c], h, rfl⟩

/-- The exchange is called once, without the vault's signature. -/
theorem exchange_calls {mem : Memory} {infos : Ptr} {i count : UInt64} {s s' : SvmState} {u : Unit}
    (h : mem.exchange infos i count s = .ok u s') : ∃ s₁ n call, s₁.cpiCalls = s.cpiCalls ∧
      mem.invoke infos n 0 s₁ = .ok () s' ∧ s'.cpiCalls = s.cpiCalls ++ [call] ∧ Unsigned s₁ call := by
  induction i using Memory.exchange.induct (count := count) generalizing s with
  | case1 i more ih =>
    rw [Memory.exchange, dite_eq_left more] at h
    step e h; have c₁ := (Calls.reads account_reads).none e
    step e h; have c₂ := (Calls.reads account_reads).none e
    step e h; have c₃ := (Calls.reads Reads.require).none e
    step e h; have c₄ := (Calls.reads account_reads).none e
    split at h
    · step e h; have c₅ := pass_quiet.none e
      rw [← c₁, ← c₂, ← c₃, ← c₄, ← c₅]; exact ih h
    · step e h; have c₅ := (Calls.reads Reads.load8).none e
      step e h; have c₆ := pass_quiet.none e
      rw [← c₁, ← c₂, ← c₃, ← c₄, ← c₅, ← c₆]; exact ih h
  | case2 i done =>
    rw [Memory.exchange, dite_eq_right done] at h
    obtain ⟨c, e, unsigned⟩ := invoke_calls h
    exact ⟨s, _, c, rfl, h, e, unsigned rfl⟩

end Vault
