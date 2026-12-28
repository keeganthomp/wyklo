import Vault.Proofs.MemoryWithdraw

/-! # What a trade touches, what the vault signs for it, and what the exchange cannot reach -/

namespace Vault

open LeanSVM LeanSVM.Verify

variable {input : Input} {sizes : AccountView → Nat} {sp : Nat} {s : SvmState} {p q : Ptr} {n : Nat}
  {infos data : Ptr} {len : UInt64}

/-- From `s` to `s'` the vault noted when these prices were published, and nothing else changed. -/
structure Remembered (s s' : SvmState) (vault token usdc : AccountView) : Prop where
  same : Same (Except vault Field.tokenPricedAt 8) s s'
  token : s'.readU32 (vault + (88 + Field.tokenPricedAt)) = s.readU32 (token + (88 + PriceField.publishedAt))
  usdc : s'.readU32 (vault + (88 + Field.usdcPricedAt)) = s.readU32 (usdc + (88 + PriceField.publishedAt))

section
variable {vault : AccountView} (r : Ready input sizes sp s) (v : input.Has vault) (full : sizes vault = 121)
include r v full

/-- `rememberPrices` writes the two times. -/
theorem rememberPrices_safe {a b : AccountView} (ha : input.Has a) (hb : input.Has b) (fa : sizes a = 134)
    (fb : sizes b = 134) :
    Safe input (rememberPrices vault a b) s fun _ s' => Ready input sizes sp s' ∧ Remembered s s' vault a b := by
  have vb := r.laid.bounds v
  have at_ : ∀ k : UInt64, k.toNat ≤ 121 → (vault + (88 + k)).toNat = vault.toNat + 88 + k.toNat := fun k h => by
    rw [show vault + (88 + k) = field vault k from offset_field]; unfold field; place
  have put : ∀ {s : SvmState} (k : UInt64) (time : UInt32), Ready input sizes sp s → k.toNat + 4 ≤ 121 →
      Safe input (vault.writeDataU32 k time) s fun _ s' =>
        Ready input sizes sp s' ∧ Wrote (vault + (88 + k)) 4 s s' ∧ s'.readU32 (vault + (88 + k)) = time :=
    fun k _ r h => Writes.leaves (r.store32 (v.freeData r.laid k 4 (by omega) (by omega))) fun h => by
      cases h; exact readU32_writeU32_same _ _ _
  have first := at_ Field.tokenPricedAt (by decide)
  have second := at_ Field.usdcPricedAt (by decide)
  rw [show Field.tokenPricedAt.toNat = 112 from rfl] at first
  rw [show Field.usdcPricedAt.toNat = 116 from rfl] at second
  have start := first
  rw [show vault + (88 + Field.tokenPricedAt) = field vault Field.tokenPricedAt from offset_field] at start
  unfold rememberPrices
  refine .load32 (r.allow (ha.data r.laid _ 4 (by rw [fa]; decide))) ?_
  refine .load32 (r.allow (hb.data r.laid _ 4 (by rw [fb]; decide))) ?_
  refine (put _ _ r (by decide)).bind fun _ s₁ ⟨r, w₁, e₁⟩ => (put _ _ r (by decide)).imp fun _ s₂ ⟨r, w₂, e₂⟩ => ?_
  refine ⟨r, (w₁.toSame.sub fun _ h => ?_).trans (w₂.toSame.sub fun _ h => ?_), ?_, e₂⟩
  · have : Outside (field vault Field.tokenPricedAt) 8 _ := h.2
    unfold Outside at *; omega
  · have : Outside (field vault Field.tokenPricedAt) 8 _ := h.2
    unfold Outside at *; omega
  · exact (w₂.readU32 (by omega) (by omega)).trans e₁

/-- `charge` writes the two allowances and when they were refilled. -/
theorem charge_safe {now valueIn valueOut : UInt64} :
    Safe input (charge vault now valueIn valueOut) s fun _ s' => Same (Except vault Field.lossLeft 24) s s' := by
  have at_ : ∀ k : UInt64, k.toNat + 8 ≤ 121 → Allowed input s (vault + (ABI.accDataOffset + k)) 8 := fun k h =>
    r.allow (v.data r.laid k 8 (by omega) (by omega))
  have b := r.laid.bounds v
  have put : ∀ {s : SvmState} (k v' : UInt64), Ready input sizes sp s → 88 ≤ k.toNat → k.toNat + 8 ≤ 112 →
      Safe input (vault.writeDataU64 k v') s fun _ s' =>
        Ready input sizes sp s' ∧ Same (Except vault Field.lossLeft 24) s s' := by
    intro s k v' r low high
    unfold AccountView.writeDataU64
    rw [offset_field]
    refine (r.store64 (v.freeField r.laid k 8 (by omega) (by omega))).imp
      fun _ _ ⟨r, w⟩ => ⟨r, w.toSame.sub fun x h => ?_⟩
    have h₁ : (field vault k).toNat = vault.toNat + 88 + k.toNat := by place
    have h₂ : (field vault Field.lossLeft).toNat = vault.toNat + 88 + 88 := by
      have : Field.lossLeft.toNat = 88 := rfl
      place
    have := h.2; unfold Outside at *; omega
  unfold charge
  refine .load64 (at_ _ (by decide)) <| .load64 (at_ _ (by decide)) <| .load64 (at_ _ (by decide)) ?_
  refine .load64 (at_ _ (by decide)) <| .load64 (at_ _ (by decide)) <| .check fun _ => .check fun _ => ?_
  refine (put _ _ r (by decide) (by decide)).bind fun _ _ ⟨r, a⟩ =>
      (put _ _ r (by decide) (by decide)).bind fun _ _ ⟨r, b⟩ => ?_
  exact (put _ _ r (by decide) (by decide)).imp fun _ _ ⟨_, c⟩ => a.trans (b.trans c)
end

/-- The limits are the same if the bytes that hold them are. -/
theorem ledger_same {vault : AccountView} {s' : SvmState} (wrap : vault.toNat + 200 ≤ 2 ^ 64)
    (h : ∀ x : UInt64, vault.toNat + 160 ≤ x.toNat → x.toNat < vault.toNat + 200 → s'.mem x = s.mem x) :
    ledger vault s' = ledger vault s := by
  have read : ∀ k : UInt64, 160 ≤ k.toNat → k.toNat ≤ 192 → s'.readU64 (vault + k) = s.readU64 (vault + k) := by
    intro k low high
    have at_ : (vault + k).toNat = vault.toNat + k.toNat := add_nat (by omega)
    refine readU64_eq_of_memEqRange (by omega) fun x ⟨a, b⟩ => h x (by omega) ?_
    simp only [UInt64.reduceToNat] at b; omega
  unfold ledger
  simp only [read _ (by decide : 160 ≤ (88 + Field.lossCap : UInt64).toNat) (by decide),
    read _ (by decide : 160 ≤ (88 + Field.volumeCap : UInt64).toNat) (by decide),
    read _ (by decide : 160 ≤ (88 + Field.lossLeft : UInt64).toNat) (by decide),
    read _ (by decide : 160 ≤ (88 + Field.volumeLeft : UInt64).toNat) (by decide),
    read _ (by decide : 160 ≤ (88 + Field.refilledAt : UInt64).toNat) (by decide)]

/-- The account a trade sells from: the vault's USDC if it is buying, its other token if not. -/
def selling (input : Input) (buying : Bool) : AccountView := if buying then input.account 2 else input.account 3

/-- The accounts of letting the trading key spend from the account sold from. The vault signs. -/
def lending (input : Input) (buying : Bool) : Passing
  | 0 => ⟨selling input buying, 1, 0⟩
  | 1 => ⟨input.account 0, 0, 0⟩
  | _ => ⟨input.account 1, 0, 1⟩

/-- `x` is in the vault's account. -/
def Inner (input : Input) (x : UInt64) : Prop :=
  (input.account 1).toNat ≤ x.toNat ∧ x.toNat < (input.account 1).toNat + 88 + input.room (input.account 1)

/-- `acc` is the vault's own account for the token at `mint`, where wallets look for it. -/
def Ours (s : SvmState) (vault acc : AccountView) (mint : Key) (bump : UInt8) : Prop :=
  (key s acc.keyPtr).bytes = Sha256.hash (associated (key s vault.keyPtr) (key s acc.ownerPtr) mint bump)

/-- **A trade from end to end.** `priced`, `remembered`, `lent` and `after` are the moments when the prices are read,
when the vault has noted their times, when the trading key may spend, and when the exchange is done. -/
structure Traded (input : Input) (data : Ptr) (len : UInt64) (s s' priced remembered lent after : SvmState)
    (tens tokenPrice usdcPrice valueIn valueOut : UInt64) : Prop where
  signed : SignedBy s (input.account 1) (input.account 0) Field.tradingKey (data + len)
  /-- Both token accounts belonged to a token program before the exchange ran, and are the vault's own. -/
  usdcKnown : TokenAccount s (input.account 2)
  tokenKnown : TokenAccount s (input.account 3)
  usdc : Ours s (input.account 1) (input.account 2) usdcMint (s.readU8 (data + 18))
  token : Ours s (input.account 1) (input.account 3) (key s (input.account 7).keyPtr) (s.readU8 (data + 19))
  unmoved : Same Handed s priced
  prices : Quoted priced (input.account 1) (input.account 4) (input.account 5) (input.account 6) (input.account 7)
    s.unixTimestamp (s.readU8 (data + 1) == buy) tens tokenPrice usdcPrice
  /-- No older price can be used after these. -/
  times : Remembered priced remembered (input.account 1) (input.account 4) (input.account 5)
  /-- The vault signs for this one amount, to the program that the account sold from belongs to. -/
  lend : Asked input (lending input (s.readU8 (data + 1) == buy)) 3
      (key s (selling input (s.readU8 (data + 1) == buy)).ownerPtr)
      ([TokenTag.approve] ++ littleEndian (s.readU64 (data + 2))) remembered lent
  exchange : Asked input (route input) (input.count - 8) exchangeProgram
    (memReadBytes s.mem (data + swapSize) (len - swapSize).toNat) lent after
  /-- Neither call could write to the vault. -/
  outOfReach : ∀ x, Inner input x → after.mem x = remembered.mem x
  counted : Counted s after after (input.account 2) (input.account 3) (s.readU8 (data + 1) == buy) tens
    (s.readU64 (data + 10)) tokenPrice usdcPrice valueIn valueOut
  charged : charge (input.account 1) s.unixTimestamp valueIn valueOut after = .ok () s'
  /-- All that is written after that is the two allowances and when they were refilled. -/
  rest : Same (Except (input.account 1) Field.lossLeft 24) after s'

/-- **The limits hold for real trades.** The exchange left them alone and the trade was charged for, so a trade is one
step of what `stolen_key_loss_bounded` is about. -/
theorem Traded.charges {s' priced remembered lent after : SvmState}
    {tens tokenPrice usdcPrice valueIn valueOut : UInt64} (laid : input.Laid) (few : 1 < input.count)
    (h : Traded input data len s s' priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut) :
    Charged (ledger (input.account 1) s) (ledger (input.account 1) s') valueIn.toNat valueOut.toNat := by
  have b := laid.bounds (laid.has few)
  have pricedAt : (field (input.account 1) Field.tokenPricedAt).toNat = (input.account 1).toNat + 200 := by
    have : Field.tokenPricedAt.toNat = 112 := rfl
    unfold field; place
  have room : 10240 ≤ input.room (input.account 1) := Nat.le_add_left _ _
  have before : ledger (input.account 1) after = ledger (input.account 1) s := by
    refine ledger_same (by omega) fun x low high => (h.outOfReach x ⟨by omega, by omega⟩).trans ?_
    refine (h.times.same.mem x ⟨?_, ?_⟩).trans (h.unmoved.mem x ?_)
    · unfold Handed; omega
    · unfold Outside; omega
    · unfold Handed; omega
  exact before ▸ charge_ok (by unfold InMemory; omega) h.charged

theorem checkedSub_safe {a b e : UInt64} :
    Safe input (checkedSub64 a b e) s fun c s' => s = s' ∧ b ≤ a ∧ c = a - b :=
  ⟨by unfold checkedSub64; exact .bind .require fun _ => .pure, checkedSub_ok⟩

theorem swap_safe {count : UInt64} (g : Begun input infos data len s) (all : count.toNat = input.count)
    (enough : 8 < input.count) (long : 20 < len.toNat) :
    Safe input (swap inputStart infos data len count) s fun _ s' =>
      ∃ priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut,
        Traded input data len s s' priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut := by
  obtain ⟨r, b, fresh, -, -, apart⟩ := id g
  have at_ : ∀ {sizes sp} (k : UInt64) (n : Nat), k.toNat + n ≤ 20 → Within input sizes sp (data + k) n := fun k n h =>
    (g.within _ _).part k n (by omega)
  have handed : ∀ (k : UInt64) (n : Nat), 0 < n → k.toNat + n ≤ 20 → Covers Handed (data + k) n := fun k n few h =>
    g.handed.part k n few (by omega)
  unfold swap loadU8 loadU64 storeU8 storeU64
  refine r.account 0 0 (by omega) fun g₀ => r.account 1 1 (by omega) fun v => ?_
  refine r.account 2 2 (by omega) fun u => r.account 3 3 (by omega) fun t => ?_
  refine .read requireVault_reads (requireVault_inside r v g₀ g.program (by decide)) fun _ signed => ?_
  have vaultFull : size input.start (input.account 1) = 121 :=
      (r.sizes v).symm.trans (congrArg UInt64.toNat signed.size)
  refine .load8 (r.allow (at_ 1 1 (by decide))) <| .check fun _ => ?_
  refine .load64 (r.allow (v.data r.laid _ 8 (by rw [vaultFull]; decide))) ?_
  refine r.account 6 6 (by omega) fun l => r.account 7 7 (by omega) fun m => ?_
  refine .read requireListing_reads (requireListing_inside r l m g.program) fun _ listed => ?_
  have listingFull : size input.start (input.account 6) = 80 :=
      (r.sizes l).symm.trans (congrArg UInt64.toNat listed.size)
  refine .load64 (r.allow (l.data r.laid _ 8 (by rw [listingFull]; decide))) ?_
  refine .load64 (r.allow (at_ 10 8 (by decide))) ?_
  refine .read requireTokenAccount_reads (requireTokenAccount_inside r u) fun _ usdcKnown => ?_
  refine .read requireTokenAccount_reads (requireTokenAccount_inside r t) fun _ tokenKnown => ?_
  have usdcFull := usdcKnown.long r u
  have tokenFull := tokenKnown.long r t
  refine .read held_reads (held_inside r u usdcFull) fun _ e => ?_; subst e
  refine .read held_reads (held_inside r t tokenFull) fun _ e => ?_; subst e
  -- The clock, and whose the token accounts are.
  refine (unixTime_safe r (by decide)).bind fun now s₁ ⟨r₁, k₁, time⟩ => ?_
  subst time
  refine .check fun _ => .check fun _ => ?_
  refine (setKey_safe (p := dataAt) r₁ (free_scratch 0x180 32)).bind fun _ s₂ ⟨r₂, w₂, wrote⟩ => ?_
  have h₂ := (Kept.handed k₁).trans (w₂.handed (by rw [data_nat]; decide))
  refine .load8 (r₂.allow (at_ 18 1 (by decide))) ?_
  rw [h₂.readU8 (handed 18 1 (by decide) (by decide))]
  refine (requireAssociated_safe r₂ (by decide) u v ((free_scratch 0x180 32).within r.laid r.fits)
    (data_kept 32 (by decide) (by decide))).bind fun _ s₃ ⟨r₃, k₃, usdcOurs⟩ => ?_
  have h₃ := h₂.trans (Kept.handed k₃)
  refine .load8 (r₃.allow (at_ 19 1 (by decide))) ?_
  rw [h₃.readU8 (handed 19 1 (by decide) (by decide))]
  refine (requireAssociated_safe r₃ (by decide) t v (m.header r.laid _ 32)
    ((keys_handed r.laid m).sub fun x h => .inr h)).bind fun _ s₄ ⟨r₄, k₄, tokenOurs⟩ => ?_
  have h₄ := h₃.trans (Kept.handed k₄)
  -- The prices.
  refine r₄.account 4 4 (by omega) fun tu => r₄.account 5 5 (by omega) fun uu => ?_
  refine (readPrice_inside r₄ v vaultFull tu).bind fun quoted _ ⟨e, tokenPriced, tuFull⟩ => ?_
  subst e
  have feeds := fun {p q : Ptr} (a : Within input (size input.start) (inner - 40 - 200 - 200) p 32)
    (b : Within input (size input.start) (inner - 40 - 200 - 200) q 32) => pubkeyEq_inside (r₄.allow a) (r₄.allow b)
  refine .read pubkeyEq_reads (feeds (tu.field r.laid _ 32 (by rw [tuFull]; decide))
    (l.field r.laid _ 32 (by rw [listingFull]; decide))) fun _ same => .check fun yes => ?_
  rw [same yes] at tokenPriced
  refine .read perToken_reads (perToken_inside r₄ m l listingFull) fun tokenPrice per => ?_
  refine (readPrice_inside r₄ v vaultFull uu).bind fun usdcPrice _ ⟨e, usdcPriced, uuFull⟩ => ?_
  subst e
  refine r₄.is (uu.field r.laid _ 32 (by rw [uuFull]; decide)) fun _ same => .check fun yes => ?_
  rw [same yes] at usdcPriced
  refine .load32 (r₄.allow (uu.data r.laid _ 4 (by rw [uuFull]; decide))) <| .check fun exponent => ?_
  refine .read scaleOf_reads (scaleOf_inside r₄ m tu tuFull) fun tens scaled => ?_
  have prices : Quoted s₄ (input.account 1) (input.account 4) (input.account 5) (input.account 6)
      (input.account 7) _ _ _ _ _ :=
    ⟨quoted, tokenPriced, usdcPriced, beq_iff_eq.mp exponent, per, scaled⟩
  refine (rememberPrices_safe r₄ v vaultFull tu uu tuFull uuFull).bind fun _ s₅ ⟨r₅, times⟩ => ?_
  have h₅ := (h₄.sub (L := Except (input.account 1) Field.tokenPricedAt 8) fun _ h => h.1).trans times.same
  -- The account sold from is not the vault, which is smaller than any token account.
  generalize side : (s.readU8 (data + 1) == buy) = buying at *
  have sold : input.Has (selling input buying) := by unfold selling; split <;> assumption
  have ne : selling input buying ≠ input.account 1 := fun e => by
    have full : 165 ≤ size input.start (selling input buying) := by unfold selling; split <;> assumption
    rw [e, vaultFull] at full; exact absurd full (by decide)
  have vb := r.laid.bounds v
  have pricedAt : (field (input.account 1) Field.tokenPricedAt).toNat = (input.account 1).toNat + 200 := by
    have : Field.tokenPricedAt.toNat = 112 := rfl
    unfold field; place
  have roomy : 121 ≤ input.room (input.account 1) := vaultFull ▸ r.fits v
  have beyondVault : ∀ x : UInt64, data.toNat ≤ x.toNat → Except (input.account 1) Field.tokenPricedAt 8 x :=
    fun x h => by
    have := apart v
    exact ⟨by unfold Handed; omega, by unfold Outside; omega⟩
  have dataFits := g.handed.1
  have place_ : ∀ k : UInt64, k.toNat ≤ len.toNat → (data + k).toNat = data.toNat + k.toNat := fun k h =>
      add_nat (by omega)
  -- The first call.
  refine Safe.bind (signAsVault_safe r₅) fun _ s₆ ⟨r₆, w₆⟩ => ?_
  have h₆ := w₆.handed (by rw [seeds_nat]; decide)
  have ownerHanded := owner_handed r.laid sold
  refine (r₆.empty.more 0 1 (r₆.puts8 (free_data 0 1))).bind fun _ s₈ f => ?_
  refine .load64 (f.ready.allow (at_ 2 8 (by decide))) ?_
  have h₈ := h₅.trans ((h₆.trans (f.kept.sub data_handed)).sub fun _ h => h.1)
  rw [h₈.readU64 ⟨by rw [place_ 2 (by simp; omega)]; simp only [UInt64.reduceToNat]; omega, fun x low _ =>
    beyondVault x (by rw [place_ 2 (by simp; omega)] at low; omega)⟩]
  refine (f.more 1 8 (f.ready.puts64 (free_data 1 8))).bind fun _ s₉ f => ?_
  have b : Buffer infos (inner - 40 - 200 - 200) := ⟨by have := b.low; omega, b.high⟩
  refine (f.ready.describe.pass (pass := lending input buying) b sold).bind fun _ _ d => ?_
  refine (d.pass b g₀).bind fun _ _ d => (d.pass b v).bind fun _ s₁₀ d => ?_
  refine (call_safe d.ready b (n := 3) (by decide) rfl d.described
    (header_covers (ownerHanded.sub fun _ h => .inr h)
      (.inr (Nat.le_trans (by decide) (ownerHanded.2 _ (Nat.le_refl _) (by omega)))))
    (header_covers (data_kept 9 (by decide) (by decide)) (.inr (by rw [data_nat]; decide)))).bind fun _ lent ⟨rl, c⟩ =>
        ?_
  have same := h₆.trans ((f.kept.sub data_handed).trans (Kept.handed d.kept))
  have first := c.asked r.laid b same
  rw [same.key ownerHanded, h₅.key ⟨ownerHanded.1, fun x low high => ⟨ownerHanded.2 x low high, by
      have := r.laid.bounds sold; have := r.laid.apart sold v ne
      have : (selling input buying).ownerPtr.toNat = (selling input buying).toNat + 40 := by place
      unfold Outside; omega⟩⟩, show (9 : UInt64).toNat = 9 from rfl,
    bytes_same d.kept.mem (data_kept 9 (by decide) (by decide)), f.holds] at first
  have inRoom : ∀ {pass : Passing} {n : Nat} (x : UInt64), Inner input x →
      (∀ acc, CanWrite pass n acc → input.Has acc ∧ acc ≠ input.account 1) → Handed x ∧ Untouched input pass n x :=
    fun x h others => ⟨by have := h.1; unfold Handed; omega, fun acc w => by
      have ⟨has, ne⟩ := others acc w
      have := r.laid.apart has v ne; have := h.1; have := h.2; omega⟩
  -- The exchange.
  refine (setKey_safe (p := programAt) rl (free_scratch 0x160 32)).bind fun _ s₁₁ ⟨r₁₁, w₁₁, exchangeKey⟩ => ?_
  refine (header_safe r₁₁).bind fun _ s₁₂ ⟨r₁₂, w₁₂, header⟩ => ?_
  have h₁₂ := (w₁₁.handed (by rw [program_nat]; decide)).trans (w₁₂.handed (by rw [header_nat]; decide))
  have rest : (len - swapSize).toNat = len.toNat - 20 :=
    UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (Nat.le_of_lt long))
  have routeHanded : Covers Handed (data + swapSize) (len - swapSize).toNat :=
    g.handed.part swapSize _ (by omega) (by rw [rest]; change 20 + _ ≤ _; omega)
  refine (exchange_safe (i := swapAccounts) r₁₂ b all (Nat.le_refl 8) (by rw [all]; exact Nat.le_of_lt enough) header
    (fun _ h => absurd h (Nat.not_lt_zero _)) program_kept (routeHanded.sub fun _ h => .inr h)
    (fun k low high => absurd high (Nat.not_lt.mpr low))).bind fun _ after ⟨ra, c, others⟩ => ?_
  have second := c.asked r.laid b h₁₂
  rw [w₁₂.toSame.key (header_covers program_kept (.inr (by rw [program_nat]; decide))), exchangeKey,
      bytes_same h₁₂.mem routeHanded] at second
  -- Neither call was given the vault to write to.
  have lends : ∀ acc, CanWrite (lending input buying) 3 acc → acc = selling input buying :=
      fun acc ⟨j, _, same, writes⟩ =>
    match j with
    | 0 => same.symm
    | 1 | _ + 2 => absurd rfl writes
  have routes : ∀ acc, CanWrite (route input) (input.count - 8) acc → input.Has acc ∧ acc ≠ input.account 1 :=
    fun acc ⟨j, few, same, _⟩ => by
      have : (route input j).account = input.account (j + 8) := rfl
      rw [← same, this]
      exact ⟨r.laid.has (by omega), others _ (by omega) (by omega)⟩
  have outOfReach : ∀ x, Inner input x → after.mem x = s₅.mem x := by
    intro x h
    have ⟨a, b⟩ := inRoom x h routes
    have ⟨_, d⟩ := inRoom x h fun acc w => (lends acc w ▸ ⟨sold, ne⟩ : input.Has acc ∧ acc ≠ input.account 1)
    exact (second.kept x a b).trans (first.kept x a d)
  have said : memReadBytes lent.mem (data + swapSize) (len - swapSize).toNat = memReadBytes s.mem (data + swapSize)
      (len - swapSize).toNat := by
    have start : (data + swapSize).toNat = data.toNat + 20 := place_ _ (Nat.le_of_lt long)
    refine bytes_same (K := fun x => data.toNat ≤ x.toNat) (fun x h => ?_) ⟨routeHanded.1, fun x low _ => by omega⟩
    refine (first.kept x (beyondVault x h).1 fun acc w => ?_).trans (h₅.mem x (beyondVault x h))
    have := apart sold; rw [lends acc w]; omega
  rw [said] at second
  have vaultFull' : size after (input.account 1) = 121 := by
    refine (congrArg UInt64.toNat (readU64_eq_of_memEqRange (s2 := s) ?_ fun x ⟨low, high⟩ => ?_)).trans
        ((r.sizes v).trans vaultFull) <;>
      have : ((input.account 1) + 80).toNat = (input.account 1).toNat + 80 :=
          add_nat (by simp only [UInt64.reduceToNat]; omega)
    · omega
    · simp only [UInt64.reduceToNat] at high
      exact (outOfReach x ⟨by omega, by omega⟩).trans
        (h₅.mem x ⟨by unfold Handed; omega, by unfold Outside; omega⟩)
  refine .read requireSoleControl_reads (requireSoleControl_inside ra u v) fun _ usdc => ?_
  refine .read requireSoleControl_reads (requireSoleControl_inside ra t v) fun _ token => ?_
  refine .read held_reads (held_inside ra u (Nat.le_trans (UInt64.le_iff_toNat_le.mp usdc.size)
      (Nat.le_of_eq (ra.sizes u)))) fun _ e => ?_
  subst e
  refine .read held_reads (held_inside ra t (Nat.le_trans (UInt64.le_iff_toNat_le.mp token.size)
      (Nat.le_of_eq (ra.sizes t)))) fun _ e => ?_
  subst e
  have finish : ∀ valueIn valueOut, Counted s after after (input.account 2) (input.account 3) buying tens
      (s.readU64 (data + 10))
      tokenPrice usdcPrice valueIn valueOut → Safe input (charge
          (input.account 1) s.unixTimestamp valueIn valueOut) after fun _ s' =>
        ∃ priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut,
          Traded input data len s s' priced remembered lent after tens tokenPrice usdcPrice valueIn valueOut := by
    intro valueIn valueOut counted
    have charged := charge_safe ra v vaultFull' (now := s.unixTimestamp) (valueIn := valueIn) (valueOut := valueOut)
    refine ⟨charged.1, fun h => ⟨s₄, s₅, lent, after, tens, tokenPrice, usdcPrice, valueIn, valueOut, ?_⟩⟩
    subst side
    refine ⟨signed, usdcKnown, tokenKnown, ?_, ?_, h₄, prices, times, first, second, outOfReach, counted, h,
      charged.2 h⟩
    · rw [Ours, ← h₂.key (keys_handed r.laid u), ← h₂.key (keys_handed r.laid v), ← h₂.key (owner_handed r.laid u),
        ← wrote]
      exact usdcOurs
    · rw [Ours, ← h₃.key (keys_handed r.laid t), ← h₃.key (keys_handed r.laid v), ← h₃.key (owner_handed r.laid t),
        ← h₃.key (keys_handed r.laid m)]
      exact tokenOurs
  split
  case isTrue side =>
    refine checkedSub_safe.bind fun received _ ⟨e, more, got⟩ => ?_
    subst e got
    refine .check fun enough => ?_
    have valued : Safe input (valueLow tens (balance after (input.account 3) - balance s
        (input.account 3)) tokenPrice usdcPrice) after fun v s' =>
        after = s' ∧ valueLow tens (balance after (input.account 3) - balance s
            (input.account 3)) tokenPrice usdcPrice after = .ok v after :=
      ⟨mulDiv64_inside, fun h => by obtain ⟨rfl, _⟩ := floor_reads.ok h; exact ⟨rfl, h⟩⟩
    refine valued.bind fun value _ ⟨e, h⟩ => ?_
    subst e
    exact finish _ _ (by rw [Counted, ite_eq_left side]; exact ⟨more, of_decide_eq_true enough, rfl, h⟩)
  case isFalse side =>
    refine checkedSub_safe.bind fun received _ ⟨e, more, got⟩ => ?_
    subst e got
    refine .check fun enough => ?_
    have valued : Safe input (valueHigh tens (excess (balance s (input.account 3))
        (balance after (input.account 3))) tokenPrice usdcPrice) after fun v s' =>
        after = s' ∧ valueHigh tens (excess (balance s (input.account 3))
            (balance after (input.account 3))) tokenPrice usdcPrice after = .ok v after :=
      ⟨mulDiv64Ceil_inside, fun h => by obtain ⟨rfl, _⟩ := ceil_reads.ok h; exact ⟨rfl, h⟩⟩
    refine valued.bind fun value _ ⟨e, h⟩ => ?_
    subst e
    exact finish _ _ (by rw [Counted, ite_eq_right side]; exact ⟨more, of_decide_eq_true enough, rfl, h⟩)

end Vault
