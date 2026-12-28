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

/-! ## The prices -/

/-- `price` is the end of the range Pyth's signers gave `feed` in `update`, the high one or the low one. `vault` has the
time of the last one at `last`. -/
structure Priced (s : SvmState) (vault update : AccountView) (last : UInt64) (feed : Key) (now : UInt64)
    (highest : Bool) (price : UInt64) : Prop where
  program : key s update.ownerPtr = priceProgram
  verified : s.readU8 (update + (88 + PriceField.verification)) = fullyVerified
  feed : key s (field update PriceField.feed) = feed
  fresh : now ≤ s.readU64 (update + (88 + PriceField.publishedAt)) + maxPriceAge
  notFuture : s.readU64 (update + (88 + PriceField.publishedAt)) ≤ now + maxClockLag
  notOlder : (s.readU32 (vault + (88 + last))).toUInt64 ≤ s.readU64 (update + (88 + PriceField.publishedAt))
  small : s.readU64 (update + (88 + PriceField.price)) ≤ maxPrice
  certain : s.readU64 (update + (88 + PriceField.confidence)) ≤
    s.readU64 (update + (88 + PriceField.price)) / minPriceCertainty
  price : price =
    if highest then s.readU64 (update + (88 + PriceField.price)) + s.readU64 (update + (88 + PriceField.confidence))
    else s.readU64 (update + (88 + PriceField.price)) - s.readU64 (update + (88 + PriceField.confidence))

theorem readPrice_ok {vault update : AccountView} {last now price : UInt64} {highest : Bool} {s s' : SvmState}
    (h : readPrice vault update last now highest s = .ok price s') :
    s = s' ∧ Priced s vault update last (key s (field update PriceField.feed)) now highest price := by
  unfold readPrice AccountView.dataLen AccountView.readDataU8 AccountView.readDataU32 AccountView.readDataU64 at h
  simp only [ABI.accDataOffset] at h
  step e h; obtain ⟨rfl, program⟩ := keyIs_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨verified, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨small, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨certain, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨notFuture, rfl⟩ := require_ok e
  step e h; obtain ⟨fresh, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨notOlder, rfl⟩ := require_ok e
  cases h
  simp only [beq_iff_eq, decide_eq_true_eq, Bool.and_eq_true] at *
  exact ⟨trivial, program trivial, verified, rfl, fresh, notFuture, notOlder, small.2, certain, rfl⟩

/-- No price accepted is large enough for valuing a trade with it to overflow. -/
theorem Priced.range {s : SvmState} {vault update : AccountView} {last : UInt64} {feed : Key} {now price : UInt64}
    {highest : Bool} (h : Priced s vault update last feed now highest price) : price.toNat ≤ 2 ^ 50 := by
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

/-- What the vault valued a trade with: two of Pyth's prices, the listing's and USDC's, each on the side that favors the
vault, and the first turned into the price of a token. -/
def Quoted (s : SvmState) (vault tokenUpdate usdcUpdate listing mint : AccountView) (now : UInt64) (buying : Bool)
    (tens tokenPrice usdcPrice : UInt64) : Prop :=
  ∃ quoted,
    Priced s vault tokenUpdate Field.tokenPricedAt (key s (field listing ListingField.feed)) now (!buying) quoted ∧
    Priced s vault usdcUpdate Field.usdcPricedAt usdcFeed now buying usdcPrice ∧
    s.readU32 (usdcUpdate + (88 + PriceField.exponent)) = usdcExponent ∧
    PerToken s mint listing now quoted (!buying) tokenPrice ∧ Tens s mint tokenUpdate tens

/-! ## The trade -/

/-- From `before` to `after` the vault gave up `valueIn` and got `valueOut`, in millionths of a USDC. -/
def Counted (before after valued : SvmState) (vaultUsdc vaultToken : AccountView) (buying : Bool)
    (tens minimumOut tokenPrice usdcPrice valueIn valueOut : UInt64) : Prop :=
  if buying then
    let received := balance after vaultToken - balance before vaultToken
    balance before vaultToken ≤ balance after vaultToken ∧ minimumOut ≤ received ∧
    valueIn = excess (balance before vaultUsdc) (balance after vaultUsdc) ∧
    valueLow tens received tokenPrice usdcPrice after = .ok valueOut valued
  else
    let given := excess (balance before vaultToken) (balance after vaultToken)
    balance before vaultUsdc ≤ balance after vaultUsdc ∧ minimumOut ≤ valueOut ∧
    valueOut = balance after vaultUsdc - balance before vaultUsdc ∧
    valueHigh tens given tokenPrice usdcPrice after = .ok valueIn valued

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
    let listing := accountAt mem s 6
    let mint := accountAt mem s 7
    let buying := s.readU8 (data + 1) == buy
    let now := s.unixTimestamp
    -- The trading key signed, its time is not up, and the token is on the list and has waited its time there.
    SignedBy s vault (accountAt mem s 0) Field.tradingKey (data + len) ∧
    now < s.readU64 (vault + (88 + Field.expiresAt)) ∧
    Listed s listing mint (data + len) ∧ s.readU64 (listing + (88 + ListingField.activeAt)) ≤ now ∧
    -- A token program had both of the vault's token accounts from the start.
    TokenAccount s vaultUsdc ∧ TokenAccount s vaultToken ∧
    ∃ tokenPrice usdcPrice tens valueIn valueOut, ∃ priced exchanging after valued : SvmState,
    ∃ approval exchange,
      -- Before any call, the vault read the prices.
      priced.cpiCalls = s.cpiCalls ∧
      Quoted priced vault (accountAt mem priced 4) (accountAt mem priced 5) listing mint now buying tens tokenPrice usdcPrice ∧
      -- It made two calls: one it signed, which `Traded` describes, and the exchange's without its signature.
      exchanging.cpiCalls = s.cpiCalls ++ [approval] ∧ Unsigned exchanging exchange ∧
      after.cpiCalls = s.cpiCalls ++ [approval, exchange] ∧
      -- After both, no one else can spend from either token account.
      SoleControl after vaultUsdc vault ∧ SoleControl after vaultToken vault ∧
      -- What changed hands since the start came out of the allowances.
      Counted s after valued vaultUsdc vaultToken buying tens
          (s.readU64 (data + 10)) tokenPrice usdcPrice valueIn valueOut ∧
      charge vault now valueIn valueOut valued = .ok () s' := by
  unfold swap AccountView.readDataU64 AccountView.readDataU32 at h
  simp only [ABI.accDataOffset] at h
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, signed⟩ := requireVault_reads.ok e
  step e h; cases e
  step e h; obtain ⟨-, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, listed⟩ := requireListing_reads.ok e
  step e h; cases e
  step e h; cases e
  step e h; obtain ⟨rfl, usdcKnown⟩ := requireTokenAccount_reads.ok e
  step e h; obtain ⟨rfl, tokenKnown⟩ := requireTokenAccount_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  step e h; have c₁ := unixTime_quiet.none e; obtain rfl := unixTime_ok e
  step e h; obtain ⟨unexpired, rfl⟩ := require_ok e
  step e h; obtain ⟨active, rfl⟩ := require_ok e
  step e h; have c₂ := writeKey_quiet.none e
  step e h; cases e
  step e h; have c₃ := requireAssociated_quiet.none e
  step e h; cases e
  step e h; have c₄ := requireAssociated_quiet.none e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := account_reads.ok e
  step e h; obtain ⟨rfl, tokenPriced⟩ := readPrice_ok e
  step e h; obtain ⟨rfl, tokenFeed⟩ := pubkeyEq_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  step e h; obtain ⟨rfl, perToken⟩ := perToken_reads.ok e
  step e h; obtain ⟨rfl, usdcPriced⟩ := readPrice_ok e
  step e h; obtain ⟨rfl, dollarFeed⟩ := keyIs_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := require_ok e
  step e h; cases e
  step e h; obtain ⟨exponent, rfl⟩ := require_ok e
  step e h; obtain ⟨rfl, tens⟩ := scaleOf_reads.ok e
  rw [tokenFeed rfl] at tokenPriced
  rw [dollarFeed rfl] at usdcPriced
  step e h; have c₅ := rememberPrices_quiet.none e
  step e h; have c₆ := signAsVault_quiet.none e
  step e h; have c₇ := Calls.store8.none e
  step e h; cases e
  step e h; have c₈ := Calls.store64.none e
  step e h; have c₉ := pass_quiet.none e
  step e h; have c₁₀ := pass_quiet.none e
  step e h; have c₁₁ := pass_quiet.none e
  step e h; obtain ⟨calls, d₁, one⟩ := call_calls.ok e
  obtain ⟨approval, rfl⟩ := List.length_eq_one_iff.mp one
  step e h; have c₁₂ := writeKey_quiet.none e
  step e h; have c₁₃ := writeInstruction_quiet.none e
  step e h; obtain ⟨exchanging, _, exchange, d₂, -, d₃, unsigned⟩ := exchange_calls e
  step e h; obtain ⟨rfl, usdcOurs⟩ := requireSoleControl_reads.ok e
  step e h; obtain ⟨rfl, tokenOurs⟩ := requireSoleControl_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  step e h; obtain ⟨rfl, rfl⟩ := held_reads.ok e
  have e₁ := c₄.trans (c₃.trans (c₂.trans c₁))
  have e₂ := c₅.trans e₁
  have e₃ : exchanging.cpiCalls = s.cpiCalls ++ [approval] := by
    rw [d₂, c₁₃, c₁₂, d₁, c₁₁, c₁₀, c₉, c₈, c₇, c₆, e₂]
  rw [← d₂, e₃, List.append_assoc] at d₃
  refine ⟨signed, of_decide_eq_true unexpired, listed, of_decide_eq_true active, usdcKnown, tokenKnown, ?_⟩
  split at h
  all_goals
    rename_i side
    step e h; obtain ⟨rfl, more, rfl⟩ := checkedSub_ok e
    step e h; obtain ⟨enough, rfl⟩ := require_ok e
    step e h
    refine ⟨_, _, _, _, _, _, _, _, _, _, _, e₁, ⟨_, tokenPriced, usdcPriced, eq_of_beq exponent, perToken, tens⟩,
        e₃, unsigned, d₃, usdcOurs, tokenOurs, ?_, h⟩
  · rw [Counted, ite_eq_left side]
    exact ⟨more, of_decide_eq_true enough, rfl, e⟩
  · rw [Counted, ite_eq_right side]
    exact ⟨more, of_decide_eq_true enough, rfl, e⟩

end Vault
