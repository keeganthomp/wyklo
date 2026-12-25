import Vault.Proofs.MemoryCalls

/-!
# The parts that use the stack: the clock, and checking whose a token account is
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}

/-- Taking `n` bytes of stack. -/
theorem Ready.alloc {n : UInt64} (r : Ready input sizes sp s) (k : Nat) (fits : 0x200000000 + k ≤ sp)
    (h : ((n + 7) &&& 0xFFFFFFFFFFFFFFF8).toNat = k := by decide) (h' : (n.toNat + 7) / 8 * 8 = k := by decide) :
    Safe input (rawStackAlloc n) s fun p s' => p.toNat = sp - k ∧ Ready input sizes (sp - k) s' ∧
      Same (fun _ => True) s s' ∧ s'.unixTimestamp = s.unixTimestamp := by
  have room := r.room
  have stack := r.stack
  have at_ : (s.stackSp - ((n + 7) &&& 0xFFFFFFFFFFFFFFF8)).toNat = sp - k := by
    rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by omega)), h, stack]
  refine ⟨.stack (by omega), fun e => ?_⟩
  cases e
  exact ⟨at_, ⟨⟨r.table, r.fits, r.sizes, r.heads, at_, by omega, r.solana⟩, r.laid, r.small⟩, ⟨fun _ _ => rfl, rfl⟩,
      rfl⟩

/-- Writing on the stack leaves the rest alone. -/
theorem Wrote.kept {s' : SvmState} (w : Wrote p n s s') (h : p.toNat + n ≤ stackTop) : Same Kept s s' :=
  w.toSame.sub fun x k => by unfold Kept at k; unfold Outside; omega

theorem unixTime_safe (r : Ready input sizes sp s) (fits : 0x200000000 + 40 ≤ sp) :
    Safe input unixTime s fun now s' => Ready input sizes (sp - 40) s' ∧ Same Kept s s' ∧ now = s.unixTimestamp := by
  suffices Safe input unixTime s fun _ s' => Ready input sizes (sp - 40) s' ∧ Same Kept s s' from
    ⟨this.1, fun h => ⟨(this.2 h).1, (this.2 h).2, unixTime_ok h⟩⟩
  have room := r.room
  unfold unixTime stackAlloc getClock
  refine (r.alloc 40 fits).bind fun p s₁ ⟨at_, r₁, same, _⟩ => ?_
  have clock : Safe input (sysGetClock p) s₁ fun _ s' => Ready input sizes (sp - 40) s' ∧ Wrote p 40 s₁ s' := by
    refine ⟨.clock, fun h => ?_⟩
    have free : Free input sizes (sp - 40) p 40 := .stack (by omega) (by omega)
    unfold sysGetClock at h
    split at h
    · cases h; exact ⟨r₁, ⟨⟨fun _ _ => rfl, rfl⟩, rfl, rfl⟩⟩
    split at h <;> cases h
    have at_ : ∀ k : UInt64, k.toNat ≤ 32 → (p + k).toNat = p.toNat + k.toNat := fun k hk => add_nat (by omega)
    have w : ∀ {s : SvmState} (k v : UInt64), k.toNat ≤ 32 → Wrote p 40 s (s.writeU64 (p + k) v) := fun k v hk =>
      (Wrote.store64 (by rw [at_ k hk]; omega)).widen (by rw [at_ k hk]; omega) (by rw [at_ k hk]; omega)
    have w₀ : Wrote p 40 s₁ (s₁.writeU64 p s₁.slot) := (Wrote.store64 (by omega)).widen (by omega) (by omega)
    refine (fun all => ⟨r₁.wrote free all, all⟩ : Wrote p 40 s₁ _ → _) <|
        (((w₀.trans (w 8 _ (by decide))).trans (w 16 _ (by decide))).trans (w 24 _ (by decide))).trans
      (w 32 _ (by decide))
  refine clock.bind fun _ s₂ ⟨r₂, w⟩ => .check fun _ => ?_
  have within : Within input sizes (sp - 40) p 40 := ⟨by omega, _, _, .stack, by omega, by omega⟩
  exact .load64 (r₂.allow (within.part 32 8)) <| .any ⟨r₂, (same.sub fun _ _ => trivial).trans (w.kept (by omega))⟩

/-! ## Filling a buffer -/

/-- `m` writes `bytes` at `p`, and nothing else. -/
abbrev Puts (input : Input) (sizes : AccountView → Nat) (sp : Nat) (p : Ptr) (bytes : List UInt8) (m : SolanaM Unit)
    (s : SvmState) : Prop :=
  Safe input m s fun _ s' => Ready input sizes sp s' ∧ Wrote p bytes.length s s' ∧
    memReadBytes s'.mem p bytes.length = bytes

theorem Ready.puts8 {v : UInt8} (r : Ready input sizes sp s) (free : Free input sizes sp p 1) :
    Puts input sizes sp p [v] (rawStoreU8 p v) s :=
  Writes.leaves (r.store8 free) fun h => by
    cases h; exact congrArg (· :: []) (readU8_writeU8_same s p v)

theorem Ready.puts32 {v : UInt32} (r : Ready input sizes sp s) (free : Free input sizes sp p 4) :
    Puts input sizes sp p (half v) (rawStoreU32 p v) s :=
  Writes.leaves (n := 4) (r.store32 free) fun h => by
    cases h
    show memReadBytes _ p 4 = _
    rw [half_bytes, readU32_writeU32_same]

theorem Ready.puts64 {v : UInt64} (r : Ready input sizes sp s) (free : Free input sizes sp p 8) :
    Puts input sizes sp p (littleEndian v) (rawStoreU64 p v) s :=
  Writes.leaves (n := 8) (r.store64 free) fun h => by
    cases h
    show memReadBytes _ p 8 = _
    rw [number_bytes, SvmState.readU64_writeU64_same]

theorem setKey_safe {k : Key} (r : Ready input sizes sp s) (free : Free input sizes sp p 32) :
    Safe input (writeKey p k) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 32 s s' ∧ key s' p = k :=
  Writes.leaves (writeKey_safe r free) (key_writeKey (free.within r.laid r.fits).1)

theorem writeKey_puts {k : Key} (r : Ready input sizes sp s) (free : Free input sizes sp p 32) :
    Puts input sizes sp p k.bytes (writeKey p k) s :=
  (setKey_safe r free).imp fun _ _ ⟨r, w, e⟩ => ⟨r, w, key_bytes.trans (congrArg _ e)⟩

theorem copy_ok {s' : SvmState} {u : Unit} (hp : p.toNat + 32 < 2 ^ 64) (hq : q.toNat + 32 < 2 ^ 64)
    (clear : p.toNat + 32 ≤ q.toNat ∨ q.toNat + 32 ≤ p.toNat) (h : pubkeyCopy p q s = .ok u s') :
    key s' p = key s q := by
  unfold pubkeyCopy at h
  iterate 7 step e h; cases e
  cases h
  simp (disch := apart) only [key, SvmState.readU64_writeU64_disjoint, SvmState.readU64_writeU64_same]

theorem copyKey_safe (r : Ready input sizes sp s) (free : Free input sizes sp p 32)
    (source : Within input sizes sp q 32)
    (clear : p.toNat + 32 ≤ q.toNat ∨ q.toNat + 32 ≤ p.toNat) :
    Safe input (pubkeyCopy p q) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 32 s s' ∧ key s' p = key s q :=
  Writes.leaves (pubkeyCopy_safe r free source) (copy_ok (free.within r.laid r.fits).1 source.1 clear)

theorem copy_puts (r : Ready input sizes sp s) (free : Free input sizes sp p 32) (source : Within input sizes sp q 32)
    (clear : p.toNat + 32 ≤ q.toNat ∨ q.toNat + 32 ≤ p.toNat) :
    Puts input sizes sp p (key s q).bytes (pubkeyCopy p q) s :=
  (copyKey_safe r free source clear).imp fun _ _ ⟨r, w, e⟩ => ⟨r, w, key_bytes.trans (congrArg _ e)⟩

/-- From `s₀` on, no byte that `K` holds for changed, and the buffer at `p` now starts with these `n` bytes. -/
structure Filled (input : Input) (sizes : AccountView → Nat) (sp : Nat) (K : UInt64 → Prop) (p : Ptr) (s₀ : SvmState)
    (n : Nat)
    (bytes : List UInt8) (s : SvmState) : Prop where
  ready : Ready input sizes sp s
  kept : Same K s₀ s
  holds : memReadBytes s.mem p n = bytes

theorem Filled.puts {K : UInt64 → Prop} {s₀ : SvmState} {bytes more : List UInt8} {m : SolanaM Unit}
    (f : Filled input sizes sp K p s₀ n bytes s)
    (k : UInt64) (l : Nat) (h : n = k.toNat) (long : more.length = l) (top : p.toNat + n + l < 2 ^ 64)
    (clear : ∀ x : UInt64, K x → x.toNat < p.toNat ∨ p.toNat + n + l ≤ x.toNat)
    (w : Puts input sizes sp (p + k) more m s) :
    Safe input m s fun _ s' => Filled input sizes sp K p s₀ (n + l) (bytes ++ more) s' := by
  obtain rfl : k = .ofNat n := by rw [h, UInt64.ofNat_toNat]
  refine w.imp fun _ s' ⟨r', w, holds⟩ => ?_
  have at_ : (p + .ofNat n).toNat = p.toNat + n := by rw [add_nat] <;> rw [← h]; omega
  rw [long] at w holds
  refine ⟨r', f.kept.trans (w.toSame.sub fun x k => by have := clear x k; unfold Outside; omega), ?_⟩
  rw [bytes_append, holds, bytes_same w.mem (outside_covers (by omega) (by omega)), f.holds]

theorem writeBytes_same {bytes : List UInt8} : ∀ {s : SvmState} {p : Ptr},
    (s.writeBytes p bytes).stackSp = s.stackSp ∧ (s.writeBytes p bytes).cpiHandler = s.cpiHandler ∧
    (s.writeBytes p bytes).cpiCalls = s.cpiCalls := by
  induction bytes with
  | nil => exact ⟨rfl, rfl, rfl⟩
  | cons b bytes ih => exact ih

/-- Writing a hash, or an address that is one. -/
theorem Wrote.hash {bytes : List UInt8} (h : bytes.length = 32) (wrap : p.toNat + 32 < 2 ^ 64) :
    Wrote p 32 s (s.writeBytes p bytes) :=
  have ⟨a, b, c⟩ := writeBytes_same (bytes := bytes) (s := s) (p := p)
  ⟨⟨fun x o => s.writeBytes_mem_outside p bytes x (by omega) (by unfold Outside at o; omega), c⟩, a, b⟩

theorem sha256_safe {parts count : UInt64} (r : Ready input sizes sp s) (free : Free input sizes sp p 32) :
    Safe input (sysSha256 parts count p) s fun _ s' => Ready input sizes sp s' ∧ Wrote p 32 s s' ∧
      memReadBytes s'.mem p 32 = Sha256.hash (s.readSliceVec parts count.toNat) := by
  refine ⟨.sha256, fun h => ?_⟩
  have wrap := (free.within r.laid r.fits).1
  unfold sysSha256 at h
  split at h
  · cases h
  dsimp only at h
  cases h
  generalize Sha256.hash _ = digest, Sha256.hash_length (s.readSliceVec parts count.toNat) = long
  refine ⟨r.wrote free (.hash long wrap), .hash long wrap, ?_⟩
  have := s.readBytes_writeBytes_same p digest (by omega)
  rwa [long, SvmState.readBytes_eq_memReadBytes] at this

/-- The bytes that the address of `owner`'s standard account for `mint` is the SHA-256 of. -/
def associated (owner program mint : Key) (bump : UInt8) : List UInt8 :=
  owner.bytes ++ program.bytes ++ mint.bytes ++ [bump] ++ associatedTokenProgram.bytes ++ pdaMarkerBytes

private theorem marker : pdaMarkerBytes =
    littleEndian 0x446d6172676f7250 ++ (littleEndian 0x6441646576697265 ++ (half 0x73657264 ++ [0x73])) := by decide

private theorem one_slice : s.readSliceVec p 1 = memReadBytes s.mem (s.readU64 p) (s.readU64 (p + 8)).toNat := by
  simp only [SvmState.readSliceVec, List.append_nil, SvmState.readBytes_eq_memReadBytes]

/-- **`acc` is the standard account** of `owner` for the token at `mint`. -/
theorem requireAssociated_safe {acc owner : AccountView} {mint : Ptr} {bump : UInt8} (r : Ready input sizes sp s)
    (fits : 0x200000000 + 200 ≤ sp) (a : input.Has acc) (o : input.Has owner)
        (m : Within input sizes (sp - 200) mint 32)
    (keep : Covers Kept mint 32) :
    Safe input (requireAssociated acc owner mint bump) s fun _ s' =>
      Ready input sizes (sp - 200) s' ∧ Same Kept s s' ∧
      (key s acc.keyPtr).bytes =
        Sha256.hash (associated (key s owner.keyPtr) (key s acc.ownerPtr) (key s mint) bump) := by
  have room := r.room
  unfold requireAssociated stackAlloc storeU8 storeU64 storeU32 sha256
  refine (r.alloc 200 fits).bind fun p s₀ ⟨at_, r₀, same, _⟩ => ?_
  have same : Same Kept s s₀ := same.sub fun _ _ => trivial
  have clear : ∀ {q : Ptr}, Covers Kept q 32 → p.toNat + 200 ≤ q.toNat := fun {q} h => by
    have := h.2 q (Nat.le_refl _) (by omega)
    unfold Kept at this; omega
  have keeps : ∀ {acc : AccountView} (k : UInt64), input.Has acc → k.toNat ≤ 40 → Covers Kept (acc + k) 32 :=
      fun {acc} k has hk => by
    have := r.laid.bounds has
    have : (acc + k).toNat = acc.toNat + k.toNat := add_nat (by omega)
    exact ⟨by omega, fun x _ _ => .inr (by omega)⟩
  have ko := keeps 8 o (by decide)
  have ka := keeps 8 a (by decide)
  have kp := keeps 40 a (by decide)
  have free : ∀ (k : UInt64) (n : Nat), k.toNat + n ≤ 200 → Free input sizes (sp - 200) (p + k) n := fun k n h => by
    have : (p + k).toNat = p.toNat + k.toNat := add_nat (by omega)
    exact .stack (by omega) (by omega)
  have copy : ∀ {s₁ : SvmState} {n : Nat} {bytes : List UInt8} {q : Ptr}
      (f : Filled input sizes (sp - 200) Kept p s₀ n bytes s₁)
      (k : UInt64), n = k.toNat → k.toNat ≤ 64 → Within input sizes (sp - 200) q 32 → Covers Kept q 32 →
      Safe input (pubkeyCopy (p + k) q) s₁ fun _ s' =>
        Filled input sizes (sp - 200) Kept p s₀ (n + 32) (bytes ++ (key s q).bytes) s' := by
    intro s₁ n bytes q f k h small within keep
    have := clear keep
    have : (p + k).toNat = p.toNat + k.toNat := add_nat (by omega)
    have w := copy_puts f.ready (free k 32 (by omega)) within (.inl (by omega))
    rw [f.kept.key keep, same.key keep] at w
    exact f.puts k 32 h rfl (by omega) (fun x k => by unfold Kept at k; omega) w
  have first := copy (n := 0) (bytes := []) (q := owner.keyPtr) ⟨r₀, .refl, rfl⟩ 0 rfl (by decide)
      (o.header r₀.laid 8 32) ko
  rw [UInt64.add_zero] at first
  refine first.bind fun _ s₁ f => (copy (q := acc.ownerPtr) f 32 rfl (by decide)
      (a.header r₀.laid 40 32) kp).bind fun _ s₂ f => ?_
  refine (copy f 64 rfl (by decide) m keep).bind fun _ s₃ f => ?_
  have put := fun {s₁ : SvmState} {n : Nat} {bytes more : List UInt8} {m : SolanaM Unit}
    (f : Filled input sizes (sp - 200) Kept p s₀ n bytes s₁) (k : UInt64) (l : Nat) (h : n = k.toNat)
        (long : more.length = l)
    (top : k.toNat + l ≤ 200) (w : Puts input sizes (sp - 200) (p + k) more m s₁) =>
    f.puts k l h long (by omega) (fun x k => by unfold Kept at k; omega) w
  refine (put f 96 1 rfl rfl (by decide) (f.ready.puts8 (free 96 1 (by decide)))).bind fun _ s₄ f => ?_
  refine (put f 97 32 rfl rfl (by decide) (writeKey_puts f.ready (free 97 32 (by decide)))).bind fun _ s₅ f => ?_
  refine (put f 129 8 rfl rfl (by decide) (f.ready.puts64 (free 129 8 (by decide)))).bind fun _ s₆ f => ?_
  refine (put f 137 8 rfl rfl (by decide) (f.ready.puts64 (free 137 8 (by decide)))).bind fun _ s₇ f => ?_
  refine (put f 145 4 rfl rfl (by decide) (f.ready.puts32 (free 145 4 (by decide)))).bind fun _ s₈ f => ?_
  refine (put f 149 1 rfl rfl (by decide) (f.ready.puts8 (free 149 1 (by decide)))).bind fun _ s₉ f => ?_
  -- Where those bytes are, then how many, is what the hash is asked for.
  have at_ : ∀ k : UInt64, k.toNat ≤ 200 → (p + k).toNat = p.toNat + k.toNat := fun k _ => add_nat (by omega)
  have p152 := at_ 152 (by decide); have p160 := at_ 160 (by decide); have p168 := at_ 168 (by decide)
  simp only [UInt64.reduceToNat] at p152 p160 p168
  have first : Safe input (rawStoreU64 (p + 152) p) s₉ fun _ s' => Ready input sizes (sp - 200) s' ∧
      Wrote (p + 152) 8 s₉ s' ∧
      s'.readU64 (p + 152) = p := Writes.leaves (f.ready.store64 (free 152 8 (by decide))) fun h => by
    cases h; exact SvmState.readU64_writeU64_same _ _ _
  refine first.bind fun _ t₁ ⟨r₁, w₁, pointer⟩ => ?_
  have second : Safe input (rawStoreU64 (p + 160) 150) t₁ fun _ s' => Ready input sizes (sp - 200) s' ∧
      Wrote (p + 160) 8 t₁ s' ∧ s'.readU64 (p + 160) = 150 :=
          Writes.leaves (r₁.store64 (free 160 8 (by decide))) fun h => by
    cases h; exact SvmState.readU64_writeU64_same _ _ _
  refine second.bind fun _ t₂ ⟨r₂, w₂, length⟩ => ?_
  rw [← w₂.readU64 (by omega) (by omega)] at pointer
  refine (sha256_safe r₂ (free 168 32 (by decide))).bind fun _ t₃ ⟨r₃, w₃, hash⟩ => .check fun _ => ?_
  have kept := same.trans (f.kept.trans ((w₁.kept (by omega)).trans ((w₂.kept (by omega)).trans (w₃.kept (by omega)))))
  refine .bind (.reads pubkeyEq_reads (pubkeyEq_inside (r₃.allow (a.header r₃.laid 8 32))
    (r₃.allow ((free 168 32 (by decide)).within r₃.laid r₃.fits)))) fun _ _ ⟨e, equal⟩ => ?_
  subst e
  refine Safe.require.imp fun _ _ ⟨e, yes⟩ => ?_
  subst e
  refine ⟨r₃, kept, ?_⟩
  rw [← kept.key (q := acc.keyPtr) ka, equal yes, ← key_bytes, hash]
  have words : memReadBytes t₂.mem p 150 = _ :=
    ((bytes_same w₂.mem (outside_covers (by omega) (by omega))).trans
      (bytes_same w₁.mem (outside_covers (by omega) (by omega)))).trans f.holds
  rw [show (1 : UInt64).toNat = 1 from rfl, one_slice, pointer,
      show p + 152 + 8 = p + 160 by rw [UInt64.add_assoc]; rfl, length,
    show (150 : UInt64).toNat = 150 from rfl, words]
  simp only [associated, marker, List.append_assoc, List.nil_append]

end Vault
