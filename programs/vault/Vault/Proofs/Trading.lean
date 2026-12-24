import Vault.Proofs.Calls
import Vault.Proofs.Limits
import Vault.Proofs.Price

/-!
# A trade that goes through

`swap_ok` says everything the program promises about one. It assumes nothing about the exchange, the route, or who
sent the trade: whatever they did, if the promise would not hold then the transaction failed and none of it happened.
-/

namespace Vault

open LeanSVM

/-! ## The clock and the prices -/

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

/-- `price` is the end of the range Pyth's signers gave `asset` in `update`, the high one or the low one. -/
structure Priced (s : SvmState) (vault update : AccountView) (asset now : UInt64) (highest : Bool) (price : UInt64) :
    Prop where
  program : key s update.ownerPtr = priceProgram
  verified : s.readU8 (update + (88 + PriceField.verification)) = fullyVerified
  feed : key s (field update PriceField.feed) = feed asset
  exponent : s.readU32 (update + (88 + PriceField.exponent)) = exponent asset
  fresh : now ≤ s.readU64 (update + (88 + PriceField.publishedAt)) + maxPriceAge
  notFuture : s.readU64 (update + (88 + PriceField.publishedAt)) ≤ now + maxClockLag
  notOlder : (s.readU32 (field vault (Field.pricedAt + asset * 4))).toUInt64 ≤
    s.readU64 (update + (88 + PriceField.publishedAt))
  small : s.readU64 (update + (88 + PriceField.price)) ≤ maxPrice
  certain : s.readU64 (update + (88 + PriceField.confidence)) ≤
    s.readU64 (update + (88 + PriceField.price)) / minPriceCertainty
  price : price =
    if highest then s.readU64 (update + (88 + PriceField.price)) + s.readU64 (update + (88 + PriceField.confidence))
    else s.readU64 (update + (88 + PriceField.price)) - s.readU64 (update + (88 + PriceField.confidence))

theorem readPrice_ok {vault update : AccountView} {asset now price : UInt64} {highest : Bool} {s s' : SvmState}
    (h : readPrice vault update asset now highest s = .ok price s') : Priced s vault update asset now highest price := by
  unfold readPrice AccountView.dataLen AccountView.readDataU8 AccountView.readDataU32 AccountView.readDataU64 loadU32 at h
  simp only [ABI.accDataOffset] at h
  step e h; obtain ⟨rfl, program⟩ := keyIs_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨verified, rfl⟩ := require_ok e
  step e h; obtain ⟨rfl, feed⟩ := keyIs_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨exponent, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨small, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨certain, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨notFuture, rfl⟩ := require_ok e
  step e h; obtain ⟨fresh, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨notOlder, rfl⟩ := require_ok e
  step e h; cases e
  cases h
  simp only [beq_iff_eq, decide_eq_true_eq, Bool.and_eq_true] at *
  exact ⟨program trivial, verified, feed trivial, exponent, fresh, notFuture, by simpa using notOlder, small.2, certain, rfl⟩

/-- No price accepted is large enough for valuing a trade with it to overflow. -/
theorem Priced.range {s : SvmState} {vault update : AccountView} {asset now price : UInt64} {highest : Bool}
    (h : Priced s vault update asset now highest price) : price.toNat ≤ 2 ^ 50 := by
  have small := UInt64.le_iff_toNat_le.mp h.small
  have certain := UInt64.le_iff_toNat_le.mp h.certain
  rw [UInt64.toNat_div] at certain
  rw [h.price]
  generalize (s.readU64 (update + (88 + PriceField.price))) = p at *
  generalize (s.readU64 (update + (88 + PriceField.confidence))) = c at *
  change p.toNat ≤ 2 ^ 48 at small
  change c.toNat ≤ p.toNat / 200 at certain
  split
  · rw [UInt64.toNat_add]; omega
  · rw [UInt64.toNat_sub_of_le _ _ (UInt64.le_iff_toNat_le.mpr (by omega))]; omega

/-! ## The trade -/

/-- From `before` to `after` the vault gave up `valueIn` and got `valueOut`, in millionths of a USDC. -/
def Counted (before after valued : SvmState) (vaultUsdc vaultToken : AccountView) (buying : Bool)
    (asset minimumOut tokenPrice usdcPrice valueIn valueOut : UInt64) : Prop :=
  if buying then
    let received := balance after vaultToken asset - balance before vaultToken asset
    balance before vaultToken asset ≤ balance after vaultToken asset ∧ minimumOut ≤ received ∧
    valueIn = excess (balance before vaultUsdc usdc) (balance after vaultUsdc usdc) ∧
    valueLow asset received tokenPrice usdcPrice after = .ok valueOut valued
  else
    let given := excess (balance before vaultToken asset) (balance after vaultToken asset)
    balance before vaultUsdc usdc ≤ balance after vaultUsdc usdc ∧ minimumOut ≤ valueOut ∧
    valueOut = balance after vaultUsdc usdc - balance before vaultUsdc usdc ∧
    valueHigh asset given tokenPrice usdcPrice after = .ok valueIn valued

theorem checkedSub_ok {a b c e : UInt64} {s s' : SvmState} (h : checkedSub64 a b e s = .ok c s') :
    s = s' ∧ b ≤ a ∧ c = a - b := by
  unfold checkedSub64 at h
  step r h
  obtain ⟨enough, rfl⟩ := require_ok r
  cases h
  exact ⟨rfl, of_decide_eq_true enough, rfl⟩

/-- **What a trade guarantees.** -/
theorem swap_ok {mem : Memory} {infos data : Ptr} {len count : UInt64} {s s' : SvmState} {u : Unit}
    (h : swap mem infos data len count s = .ok u s') :
    let vault := accountAt mem s 1
    let vaultUsdc := accountAt mem s 2
    let vaultToken := accountAt mem s 3
    let buying := s.readU8 (data + 1) == buy
    let asset := (s.readU8 (data + 2)).toUInt64
    let now := s.unixTimestamp
    -- The trading key signed, its time is not up, and the token is one the vault trades.
    SignedBy s vault (accountAt mem s 0) Field.tradingKey (data + len) ∧
    now < s.readU64 (vault + (88 + Field.expiresAt)) ∧ usdc < asset ∧ asset < assetCount ∧
    ∃ tokenPrice usdcPrice valueIn valueOut, ∃ s₁ s₂ exchanging after valued : SvmState, ∃ approval exchange,
      -- Before any call, the vault read two of Pyth's prices, each on the side that favors the vault.
      s₁.cpiCalls = s.cpiCalls ∧ Priced s₁ vault (accountAt mem s₁ 4) asset now (!buying) tokenPrice ∧
      s₂.cpiCalls = s.cpiCalls ∧ Priced s₂ vault (accountAt mem s₂ 5) usdc now buying usdcPrice ∧
      -- It made two calls, and the exchange's went without its signature.
      exchanging.cpiCalls = s.cpiCalls ++ [approval] ∧ Unsigned exchanging exchange ∧
      after.cpiCalls = s.cpiCalls ++ [approval, exchange] ∧
      -- After both, no one else can spend from either token account.
      SoleControl after vaultUsdc vault ∧ SoleControl after vaultToken vault ∧
      -- What changed hands since the start came out of the allowances.
      Counted s after valued vaultUsdc vaultToken buying asset (s.readU64 (data + 11)) tokenPrice usdcPrice valueIn valueOut ∧
      charge vault now valueIn valueOut valued = .ok () s' := by
  unfold swap AccountView.readDataU64 at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, signed⟩ := requireVault_reads.ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨known, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  step e h; cases e
  step e h; have c₁ := unixTime_quiet.none e; obtain rfl := unixTime_ok e
  step e h; obtain ⟨unexpired, rfl⟩ := require_ok e
  step e h; cases e
  step e h; have c₂ := requireAssociated_quiet.none e
  step e h; cases e
  step e h; have c₃ := requireAssociated_quiet.none e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; have c₄ := readPrice_quiet.none e; have tokenPriced := readPrice_ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; have c₅ := readPrice_quiet.none e; have usdcPriced := readPrice_ok e
  step e h; have c₆ := signAsVault_quiet.none e
  step e h; have c₇ := writeKey_quiet.none e
  step e h; have c₈ := Calls.store8.none e
  step e h; cases e
  step e h; have c₉ := Calls.store64.none e
  step e h; have c₁₀ := pass_quiet.none e
  step e h; have c₁₁ := pass_quiet.none e
  step e h; have c₁₂ := pass_quiet.none e
  step e h; obtain ⟨calls, d₁, one⟩ := call_calls.ok e
  obtain ⟨approval, rfl⟩ := List.length_eq_one_iff.mp one
  step e h; have c₁₃ := writeKey_quiet.none e
  step e h; have c₁₄ := writeInstruction_quiet.none e
  step e h; obtain ⟨exchanging, _, exchange, d₂, -, d₃, unsigned⟩ := exchange_calls e
  step e h; obtain ⟨rfl, usdcOurs⟩ := requireSoleControl_reads.ok e
  step e h; obtain ⟨rfl, tokenOurs⟩ := requireSoleControl_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  simp only [Bool.and_eq_true, decide_eq_true_eq] at known
  have e₁ := c₃.trans (c₂.trans c₁)
  have e₂ := c₄.trans e₁
  have e₃ : exchanging.cpiCalls = s.cpiCalls ++ [approval] := by
    rw [d₂, c₁₄, c₁₃, d₁, c₁₂, c₁₁, c₁₀, c₉, c₈, c₇, c₆, c₅, e₂]
  rw [← d₂, e₃, List.append_assoc] at d₃
  refine ⟨signed, of_decide_eq_true unexpired, known.1, known.2, ?_⟩
  split at h
  · rename_i buying
    step e h; obtain ⟨rfl, more, rfl⟩ := checkedSub_ok e
    step e h; obtain ⟨enough, rfl⟩ := require_ok e
    step e h
    refine ⟨_, _, _, _, _, _, _, _, _, _, _, e₁, tokenPriced, e₂, usdcPriced, e₃, unsigned, d₃, usdcOurs, tokenOurs, ?_, h⟩
    rw [Counted, ite_eq_left buying]
    exact ⟨more, of_decide_eq_true enough, rfl, e⟩
  · rename_i selling
    step e h; obtain ⟨rfl, more, rfl⟩ := checkedSub_ok e
    step e h; obtain ⟨enough, rfl⟩ := require_ok e
    step e h
    refine ⟨_, _, _, _, _, _, _, _, _, _, _, e₁, tokenPriced, e₂, usdcPriced, e₃, unsigned, d₃, usdcOurs, tokenOurs, ?_, h⟩
    rw [Counted, ite_eq_right selling]
    exact ⟨more, of_decide_eq_true enough, rfl, e⟩

end Vault
