import Vault.Proofs.MemoryEntry

/-!
# Who can change what

`account_ok` is the result: whatever anyone sends to the program, an account that belongs to it only changes in one of
the ways named here, and each takes the signature named with it. An account the instruction was not even given cannot
change at all.
-/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {infos data : Ptr} {len : UInt64} {s s' : SvmState} {acc : AccountView}

/-- Whoever holds the key `k` signed the instruction. -/
def Signed (input : Input) (s : SvmState) (k : Key) : Prop :=
  ∃ signer, input.Has signer ∧ s.readU8 (signer + 1) ≠ 0 ∧ key s signer.keyPtr = k

/-- `after` is when a price was published that is no older than `before`. Both are the last four bytes of the time, and
those are all of it until 2106. -/
def NoOlder (before after : UInt32) : Prop :=
  ∃ published : UInt64, before.toUInt64 ≤ published ∧ after = published.toUInt32

/-- What became of the account `acc` from `s` to `s'`, and by whose leave. -/
inductive Became (input : Input) (program : Ptr) (acc : AccountView) (s s' : SvmState) : Prop
  | same : Stays acc s s' → Became input program acc s s'
  /-- It is a vault, and its owner signed. -/
  | owner : size s acc = vaultSize.toNat → Signed input s (key s (field acc Field.owner)) →
      Became input program acc s s'
  /-- It is a vault, and its trading key gave itself up. -/
  | revoked : size s acc = vaultSize.toNat → Signed input s (key s (field acc Field.tradingKey)) →
      (∀ x, Stored s acc x → Outside (field acc Field.tradingKey) 32 x → s'.mem x = s.mem x) →
      key s' (field acc Field.tradingKey) = zeroKey → Became input program acc s s'
  /-- It is a vault, and its trading key traded. That was charged for, and changed nothing but what is left of the
  allowances, when they were refilled and when the last prices were published. -/
  | traded {valueIn valueOut : UInt64} : size s acc = vaultSize.toNat →
      Signed input s (key s (field acc Field.tradingKey)) →
      (∀ x, Stored s acc x → Outside (field acc Field.lossLeft) 32 x → s'.mem x = s.mem x) →
      Charged (ledger acc s) (ledger acc s') valueIn.toNat valueOut.toNat →
      NoOlder (s.readU32 (acc + (88 + Field.tokenPricedAt))) (s'.readU32 (acc + (88 + Field.tokenPricedAt))) →
      NoOlder (s.readU32 (acc + (88 + Field.usdcPricedAt))) (s'.readU32 (acc + (88 + Field.usdcPricedAt))) →
      Became input program acc s s'
  /-- It is a listing, and whoever can upgrade the program signed. -/
  | listed {signer self code : AccountView} : size s acc = listingSize.toNat → Upgrader s signer self code program →
      Became input program acc s s'

/-- What is stored in one account is not in another. -/
theorem Input.Has.elsewhere {other : AccountView} {x : UInt64} (has : input.Has acc)
    (r : Ready input (size input.start) inner s) (o : input.Has other) (ne : acc ≠ other) (h : Stored s acc x) :
    x.toNat < other.toNat + 40 ∨ other.toNat + 88 + input.room other ≤ x.toNat := by
  have := r.laid.apart has o ne
  have := r.fits has
  have := r.sizes has
  unfold Stored at h
  omega

theorem Settles.stays {other : AccountView} {size : UInt64} {program : Key} (h : Settles input other size program s s')
    (r : Ready input (Vault.size input.start) inner s) (has : input.Has acc) (o : input.Has other) (ne : acc ≠ other) :
    Stays acc s s' := fun x stored =>
  h.mem x ⟨stored_handed r.laid has stored, fun _ here =>
    List.mem_singleton.mp here ▸ has.elsewhere r o ne stored⟩

theorem Same.stays {vault : AccountView} {offset : UInt64} {n : Nat} (h : Same (Except vault offset n) s s')
    (laid : input.Laid) (has : input.Has acc) (v : input.Has vault) (ne : acc ≠ vault)
    (fits : size s acc ≤ input.room acc) (inside : offset.toNat + n ≤ 10240) : Stays acc s s' := fun x stored => by
  refine h.mem x ⟨stored_handed laid has stored, ?_⟩
  have := laid.apart has v ne
  have b := laid.bounds v
  have : (field vault offset).toNat = vault.toNat + 88 + offset.toNat := by
    have : 10240 ≤ input.room vault := Nat.le_add_left _ _
    unfold field; place
  have : 10240 ≤ input.room vault := Nat.le_add_left _ _
  unfold Stored at stored; unfold Outside
  omega

theorem SignedBy.full {signer : AccountView} {offset : UInt64} {program : Ptr}
    (h : SignedBy s acc signer offset program) : Vault.size s acc = vaultSize.toNat := congrArg UInt64.toNat h.size

theorem SignedBy.by {signer : AccountView} {offset : UInt64} {program : Ptr} (h : SignedBy s acc signer offset program)
    (has : input.Has signer) : Signed input s (key s (field acc offset)) := ⟨signer, has, h.signed, h.stored⟩

theorem Traded.became {priced remembered lent after : SvmState} {tens tokenPrice usdcPrice valueIn valueOut : UInt64}
    (h : Traded input data len s s' priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut)
    (r : Ready input (size input.start) inner s) (many : 8 < input.count)
    (guarded : input.Guarded (key s (data + len))) (has : input.Has acc)
    (owned : key s acc.ownerPtr = key s (data + len)) : Became input (data + len) acc s s' := by
  have laid := r.laid
  have v : input.Has (input.account 1) := laid.has (by omega)
  by_cases e : acc = input.account 1
  case neg =>
    -- Another account of the program's, which the route may well have named.
    have fits : ∀ {s₁ : SvmState}, Stays acc s s₁ → size s₁ acc ≤ input.room acc := fun h => by
      rw [(h.same laid has).2, r.sizes has]; exact r.fits has
    have h₁ : Stays acc s priced := fun x stored => h.unmoved.mem x (stored_handed laid has stored)
    have h₂ := h₁.trans laid has (h.times.same.stays laid has v e (fits h₁) (by decide))
    have h₃ := h₂.trans laid has (h.lend.leaves guarded has ((h₂.same laid has).1.trans owned))
    have h₄ := h₃.trans laid has (h.exchange.leaves guarded has ((h₃.same laid has).1.trans owned))
    exact .same (h₄.trans laid has (h.rest.stays laid has v e (fits h₄) (by decide)))
  subst e
  have b := laid.bounds v
  have roomy : 10240 ≤ input.room (input.account 1) := Nat.le_add_left _ _
  have full := h.signed.full
  have long : vaultSize.toNat = 121 := rfl
  have at_ : ∀ k : UInt64, k.toNat ≤ 121 →
      (field (input.account 1) k).toNat = (input.account 1).toNat + 88 + k.toNat := fun k _ => by unfold field; place
  have lossLeft := at_ Field.lossLeft (by decide)
  have tokenAt := at_ Field.tokenPricedAt (by decide)
  have usdcAt := at_ Field.usdcPricedAt (by decide)
  rw [show Field.lossLeft.toNat = 88 from rfl] at lossLeft
  rw [show Field.tokenPricedAt.toNat = 112 from rfl] at tokenAt
  rw [show Field.usdcPricedAt.toNat = 116 from rfl] at usdcAt
  -- The time in the vault now is the last four bytes of the one in the price.
  have time : ∀ {k : UInt64} {update : AccountView}, 112 ≤ k.toNat → k.toNat + 4 ≤ 120 →
      remembered.readU32 (input.account 1 + (88 + k)) = priced.readU32 (update + (88 + PriceField.publishedAt)) →
      (priced.readU32 (input.account 1 + (88 + k))).toUInt64 ≤ priced.readU64 (update + (88 + PriceField.publishedAt)) →
      NoOlder (s.readU32 (input.account 1 + (88 + k))) (s'.readU32 (input.account 1 + (88 + k))) := by
    intro k update low high
    rw [show input.account 1 + (88 + k) = field (input.account 1) k from offset_field]
    intro noted notOlder
    have here := at_ k (by omega)
    refine ⟨_, h.unmoved.readU32 (field_handed laid v k 4 (by omega)) ▸ notOlder, ?_⟩
    rw [h.rest.readU32 ⟨by omega, fun x _ _ => ⟨by unfold Handed; omega, by unfold Outside; omega⟩⟩,
      readU32_eq_of_memEqRange (s2 := remembered) (by omega) fun x ⟨low, high⟩ => h.outOfReach x ⟨by omega, by
        simp only [UInt64.reduceToNat] at high; omega⟩, noted, SvmState.readU32_eq_readU64_toUInt32]
  obtain ⟨_, token, usdc, -⟩ := h.prices
  refine .traded full (h.signed.by (laid.has (by omega))) (fun x stored out => ?_) (h.charges laid (by omega))
    (time (by decide) (by decide) h.times.token token.notOlder)
    (time (by decide) (by decide) h.times.usdc usdc.notOlder)
  have handed := stored_handed laid v stored
  unfold Stored at stored; unfold Outside at out
  refine (h.rest.mem x ⟨handed, by unfold Outside; omega⟩).trans <|
    (h.outOfReach x ⟨by omega, by omega⟩).trans <| (h.times.same.mem x ⟨handed, by unfold Outside; omega⟩).trans ?_
  exact h.unmoved.mem x handed

/-- **Only the owner can change a vault, but for what a trade is charged and giving the trading key up.** Take any
account of the program's among those an instruction was given. `s` is the moment the accounts are found, when all that
Solana handed over is still as it was. -/
theorem account_ok {u : Unit} (laid : input.Laid) (guarded : input.Guarded (key input.start (input.data + input.len)))
    (has : input.Has acc) (owned : key input.start acc.ownerPtr = key input.start (input.data + input.len))
    (h : entrypoint inputStart input.start = .ok u s') :
    ∃ s, Same Handed input.start s ∧ Became input (input.data + input.len) acc s s' := by
  obtain ⟨infos, s, g, did⟩ := (entrypoint_safe laid).2 h
  refine ⟨s, g.fresh, ?_⟩
  have r := g.ready
  rw [← g.fresh.key g.programHanded] at guarded owned
  rw [← g.fresh.key (owner_handed laid has)] at owned
  have at_ : ∀ {i : Nat}, i < input.count → accountAt inputStart s (.ofNat i) = input.account i := fun h => r.table _ h
  have memory : ∀ {a}, input.Has a → InMemory a := fun h => by
    have := laid.bounds h; unfold InMemory; omega
  cases did with
  | approve _ count ran settles =>
    have v := laid.has (i := 1) (by omega)
    by_cases e : acc = input.account 1
    case neg => exact .same (settles.stays r has v e)
    subst e
    have zero : accountAt inputStart s 0 = _ := at_ (i := 0) (by omega)
    have one : accountAt inputStart s 1 = _ := at_ (i := 1) (by omega)
    obtain ⟨-, opened, same, signed, -⟩ := approve_ok ran (one ▸ memory v)
    rw [zero, one] at signed
    rw [one] at same
    obtain rfl := same owned
    exact .owner signed.full (signed.by (laid.has (by omega)))
  | revoke _ count ran same =>
    have v := laid.has (i := 1) (by omega)
    by_cases e : acc = input.account 1
    case neg => exact .same (same.stays laid has v e (by rw [r.sizes has]; exact r.fits has) (by decide))
    subst e
    have zero : accountAt inputStart s 0 = _ := at_ (i := 0) (by omega)
    have one : accountAt inputStart s 1 = _ := at_ (i := 1) (by omega)
    obtain ⟨signed, gone⟩ := revoke_ok ran (one ▸ memory v)
    rw [zero, one] at signed
    rw [one] at gone
    rcases signed with signed | signed
    · exact .owner signed.full (signed.by (laid.has (by omega)))
    · exact .revoked signed.full (signed.by (laid.has (by omega)))
        (fun x stored out => same.mem x ⟨stored_handed laid v stored, out⟩) gone
  | withdraw _ did =>
    obtain ⟨s₁, sent, rest⟩ := did.steps
    have first := sent.leaves guarded has owned
    rcases rest with ⟨-, rfl⟩ | ⟨-, closed⟩
    · exact .same first
    · exact .same (first.trans laid has (closed.leaves guarded has ((first.same laid has).1.trans owned)))
  | close _ count ran same =>
    have v := laid.has (i := 1) (by omega)
    have o := laid.has (i := 0) (by omega)
    by_cases e : acc = input.account 1
    case neg =>
      refine .same fun x stored => same.mem x ⟨⟨stored_handed laid has stored, fun _ here =>
        List.mem_singleton.mp here ▸ has.elsewhere r v e stored⟩, ?_⟩
      have b := laid.bounds o
      have : (input.account 0 + 72).toNat = (input.account 0).toNat + 72 := by place
      by_cases e : acc = input.account 0
      · subst e; unfold Stored at stored; unfold Outside; omega
      · have := has.elsewhere r o e stored; unfold Outside; omega
    subst e
    have zero : accountAt inputStart s 0 = _ := at_ (i := 0) (by omega)
    have one : accountAt inputStart s 1 = _ := at_ (i := 1) (by omega)
    obtain ⟨-, signed, -⟩ := close_ok ran
    rw [zero, one] at signed
    exact .owner signed.full (signed.by o)
  | swap _ many did => exact did.became r many guarded has owned
  | list _ count ran settles =>
    have l := laid.has (i := 3) (by omega)
    by_cases e : acc = input.account 3
    case neg => exact .same (settles.stays r has l e)
    subst e
    have three : accountAt inputStart s 3 = _ := at_ (i := 3) (by omega)
    obtain ⟨upgrader, timed, opened, clock, same, listed, -⟩ := list_ok ran (three ▸ memory l)
    rw [three] at same listed
    obtain ⟨-, k, -⟩ := (unixTime_safe r (by decide)).2 clock
    have k := Kept.handed k
    obtain rfl := same (by rw [k.key (owner_handed laid l), k.key g.programHanded]; exact owned)
    refine .listed ?_ upgrader
    have length : (input.account 3 + 80).toNat = (input.account 3).toNat + 80 := by
      have := laid.bounds l; place
    rw [← show size opened (input.account 3) = size s (input.account 3) from congrArg UInt64.toNat (k.readU64 ⟨by
      have := laid.bounds l; omega, fun x _ _ => by have := laid.bounds l; unfold Handed; omega⟩)]
    exact congrArg UInt64.toNat listed.size

/-- A vault's limits go from `a` to `c` through any number of instructions, from anyone, that its owner did not sign. In
between, no other program can write to it. -/
inductive Unattended (program : Key) : Ledger → Ledger → Prop
  | none {a} : Unattended program a a
  | run {input acc s' c} {u : Unit} : input.Laid → input.Guarded program →
      key input.start (input.data + input.len) = program → input.Has acc → key input.start acc.ownerPtr = program →
      size input.start acc = vaultSize.toNat → ¬ Signed input input.start (key input.start (field acc Field.owner)) →
      entrypoint inputStart input.start = .ok u s' → Unattended program (ledger acc s') c →
      Unattended program (ledger acc input.start) c

/-- **While the owner stays away, all that touches the limits is trades that are charged for**, which is what
`stolen_key_loss_bounded` is about. -/
theorem Unattended.trades {program : Key} {a c : Ledger} (h : Unattended program a c) : ∃ ts, Trades a ts c := by
  induction h with
  | none => exact ⟨[], .none⟩
  | @run input acc s' c u laid guarded self has owned full away ran _ ih =>
    obtain ⟨ts, rest⟩ := ih
    subst self
    obtain ⟨s, fresh, became⟩ := account_ok laid guarded has owned ran
    have b := laid.bounds has
    have start : ledger acc s = ledger acc input.start :=
      ledger_same (by omega) fun x _ _ => fresh.mem x (by unfold Handed; omega)
    have long : size s acc = 121 := by
      have : (acc + 80).toNat = acc.toNat + 80 := by place
      refine Eq.trans (congrArg UInt64.toNat (fresh.readU64 ⟨by omega, fun x _ _ => ?_⟩)) full
      unfold Handed; omega
    -- What leaves the caps, the allowances and the time of the last refill alone leaves the limits as they were.
    have still : (∀ x, Stored s acc x → Outside (field acc Field.tradingKey) 32 x → s'.mem x = s.mem x) →
        ledger acc s' = ledger acc input.start := fun same => start ▸ ledger_same (by omega) fun x low high => by
      have : (field acc Field.tradingKey).toNat = acc.toNat + 88 + 32 := by
        have : Field.tradingKey.toNat = 32 := rfl
        unfold field; place
      exact same x (.inr ⟨by omega, by omega⟩) (by unfold Outside; omega)
    cases became with
    | same same => exact ⟨ts, still (fun x stored _ => same x stored) ▸ rest⟩
    | revoked _ _ same _ => exact ⟨ts, still same ▸ rest⟩
    | traded _ _ _ charged _ _ => exact ⟨⟨_, _⟩ :: ts, .next (start ▸ charged) rest⟩
    | listed short _ => rw [long] at short; exact absurd short (by decide)
    | owner _ signed =>
      obtain ⟨signer, known, signed, same⟩ := signed
      refine absurd ⟨signer, known, ?_, ?_⟩ away
      · have b := laid.bounds known
        have : (signer + 1).toNat = signer.toNat + 1 := by place
        rwa [← fresh.readU8 ⟨by omega, fun x _ _ => by unfold Handed; omega⟩]
      · rw [← fresh.key (keys_handed laid known), ← fresh.key (field_handed laid has _ 32)]; exact same

/-- `Input.Guarded` can be met too, by a program that does nothing. -/
theorem guarded_example {program : Key} : smallest.Guarded program := fun _ _ _ => rfl

end Vault
