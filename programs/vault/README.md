# Trading vault

A Solana program, written in [Lean 4](https://lean-lang.org), that lets someone trade from the browser without a popup on every order and without giving the browser their money.

Each person has their own vault at an address derived from their wallet. Their wallet, the **owner**, is the only key that can withdraw. A **trading key** kept in the browser can only trade the [listed tokens](#the-list-of-tokens) for USDC, within limits the owner set. There is no shared pool, and no key but the owner's can take money out.

> **Not ready for real money.** It is a prototype for local and devnet use. No one outside the project has audited it, and the compiler it depends on is new and unaudited too.

## What each key can do

There are six instructions. These five are for a vault, and [`list`](#the-list-of-tokens) is for the tokens it can trade.

| Instruction                                            | Owner | Trading key | Anyone else | Compute units |
| ------------------------------------------------------ | :---: | :---------: | :---------: | ------------: |
| `approve` a trading key, and open the vault if need be |  Yes  |             |             |    513, 1,716 |
| `revoke` it, which turns trading off                   |  Yes  |     Yes     |             |           191 |
| `withdraw` any token, only to the owner                |  Yes  |             |             |         1,629 |
| `close` the vault and get its rent back                |  Yes  |             |             |           263 |
| `swap` a token for USDC or back                        |       |     Yes     |             |  4,698, 4,729 |

The costs of a swap are a buy's and a sale's of SOL, without the exchange's own. A stock's are 5,190 and 6,255. Withdrawing needs no price, no exchange, no server and not even an open vault, so none of them can block it.

## If a trading key is stolen

A key that cannot withdraw can still try to lose money on purpose by trading at terrible prices against itself. So the vault does not trust the trade. For every swap it:

1. Reads fresh prices of the token and USDC from Pyth, neither older than the last one it used, and counts what it holds, before the exchange runs.
2. Approves the trading key to spend exactly the amount being sold, from one token account. The exchange gets the trading key's signature and never the vault's.
3. Counts what it holds again, ignoring what the exchange reported, and refuses the trade if anything is left approved or anyone else has a say over either account.
4. Takes any shortfall from a loss allowance that refills steadily over a day. Once it is spent, trades that lose value are refused.

The owner sets the allowances and an expiry when approving the key. The program caps them at a $1,000 loss and $1 million of volume a day, for seven days.

## The list of tokens

Each token a vault can trade has a small account on chain, its **listing**, so adding one does not change the program. It pairs the token with the Pyth price it is valued by. Everything else is read from the token and the price when a trade runs.

- Each token has one listing at most. The program works out its address from the token, and refuses any other.
- Only `list` writes a listing, and only for the key that can upgrade the program. That key could already change everything, so the list adds no one else to trust. If it is ever given up, the list is fixed for good.
- A new or changed listing cannot be traded for three days on mainnet, so there is time to notice a bad one and turn trading off. On devnet it works at once.
- Listing a token again with a price of all zeros takes it off at once. Its owners can still withdraw it.

A listing with the wrong price is dangerous: a stolen trading key could swap USDC for a worthless token that the vault thinks is worth something, up to the volume allowance. So check that the price is for that very token before approving one. Listing a new token costs 3,285 compute units, plus 1,500 for each address that has to be skipped, and the listing's rent is about 0.0014 SOL.

**Stocks.** Tokens can come from Solana's newer token program, Token-2022, which stocks use. A stock's token can stand for more than one share, and the number changes with dividends and splits. If the price is for a share, the listing says where the token's mint keeps that number, and the vault multiplies by it. Nothing trades for an hour before and after it changes. Before listing a stock, check that:

- Pyth has a price for that issuer's token, and whether it is for a share or for a token. Getting that wrong misprices every trade. Pyth says that its prices of tokens, such as `Crypto.STRCX/USD`, are for a whole token, so their listings hold no place for the number of shares. Its prices of stocks, such as `Equity.US.STRC/USD`, are for a share. Compare a live price with the market before listing one: a token of STRC stands for 12% more than a share, so the difference is easy to see there.
- The price is for that issuer's token. `Crypto.SPCXX/USD` is for xStocks' SpaceX, not Backpack's. A stock's own price says nothing about whether the issuer still stands behind the token, and it stops while the stock market is closed.
- The issuer announces a change on chain ahead of time. The pause cannot help with one that takes effect at once.
- You accept that the issuer can freeze, pause or take back its tokens wherever they are, in a vault or not.

## What is proven, tested and assumed

**Proven** in [Vault/Proofs](Vault/Proofs), about the very functions the program is compiled from, for every possible input and with no axioms but Lean's own. Read the statements from the top:

| Theorem                                                          | Says                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`entrypoint_ok`](Vault/Proofs/Owner.lean)                       | If the program succeeded, one of the six instructions did. There is no other way in.                                                                                                                                                                                                                                                                                         |
| [`withdraw_ok`](Vault/Proofs/Owner.lean)                         | The owner signed, their wallet showed it, and the money went to a token account they hold.                                                                                                                                                                                                                                                                                   |
| [`approve_ok`, `revoke_ok`, `close_ok`](Vault/Proofs/Owner.lean) | Who must have signed each, and what it left behind.                                                                                                                                                                                                                                                                                                                          |
| [`swap_ok`](Vault/Proofs/Trading.lean)                           | An unexpired trading key signed, the token was listed and had waited its time, a token program had both token accounts, both prices were good and no older than the last ones, the exchange was called once and without the vault's signature, no one else was left with a say over either token account, and the measured change came out of the allowances.                |
| [`list_ok`](Vault/Proofs/Owner.lean)                             | Whoever can upgrade the program signed, and the token waits its full time from then.                                                                                                                                                                                                                                                                                         |
| [`entrypoint_safe`](Vault/Proofs/MemoryEntry.lean)               | Every read and write of the whole program is inside the memory it was given, in accounts of any size. Each instruction changes only the accounts named for it, and calls only the programs named for it, with exactly these accounts, signatures and data. A trade uses the vault's own token accounts, and neither the exchange nor the token program can touch its limits. |
| [`account_ok`](Vault/Proofs/Accounts.lean)                       | Whatever anyone sends, a vault stays as it is unless its owner signed, its trading key gave itself up, or its trading key traded. A trade changes only the allowances, by what it was charged, and the times of the last refill and prices, which never go back. A listing changes only if whoever can upgrade the program signed.                                           |
| [`Unattended.trades`](Vault/Proofs/Accounts.lean)                | So however many instructions anyone sends while the owner stays away, all they do to the limits is trades like those in the next theorem.                                                                                                                                                                                                                                    |
| [`stolen_key_loss_bounded`](Vault/Proofs/Limits.lean)            | Whatever trades a thief makes, they cost at most one loss cap, plus one for each day, plus the error in the prices times the volume the limits allow.                                                                                                                                                                                                                        |
| [`valueHigh_covers`, `valueLow_covers`](Vault/Proofs/Price.lean) | If the true prices are in the range Pyth gave, a trade is never valued in the thief's favor, to the last unit.                                                                                                                                                                                                                                                               |
| [`perToken_reads`](Vault/Proofs/Price.lean)                      | A stock's price per token is its price per share times the number in the mint, rounded against the trade, and that number is not about to change.                                                                                                                                                                                                                            |

**Certified**: the compiler checks, for this program, that the bytes it wrote do what the Lean source says.

**Tested** in [tests](tests), against the compiled program in a local Solana runtime. The exchange there does [whatever an attacker tells it to](tests/HostileExchange.lean), and there is [a fake token program](tests/Impostor.lean) too. Take any one check out of the program and a test fails, but for three that nothing on Solana can trip: a call's result, a new account's size, and the size of the program's own account. [Another test](../../infra/kora/tests/jupiter.ts) trades through the real Jupiter on a local copy of mainnet, and [one more](tests/src/costs.rs) fails if an instruction gets dearer.

The compiler has an optional check of its own that reads stay inside accounts, `read-bounds`. It cannot follow this program and says so in the build's output. `entrypoint_safe` proves the same of the source, and more.

**Assumed**, and worth attacking first:

- Solana does what [lean-svm](https://github.com/aeyakovenko/lean-svm)'s model of it says, and the compiler's check of its own work is sound. Both are new and unaudited.
- Solana lays out an instruction's accounts and data as [`Input.Laid`](Vault/Proofs/Input.lean) says, and a program that is called leaves no account longer than the room Solana gave it. Its list of the transaction's instructions is well formed.
- Only this program writes to the accounts it owns, during a call and between instructions. Solana promises that of every program, and the proofs take it as given in [`Input.Guarded`](Vault/Proofs/Input.lean) and `Unattended`.
- Pyth and the token programs work as documented. Jupiter is not trusted.

## Known limits

- The loss allowance measures a trade against the price at that moment. It does not protect against the market falling.
- A thief can also gain from a price being up to ten seconds old, on as much volume as the volume allowance permits. They cannot go back to an older price after a newer one, so each move of the market can be used once.
- Only two issuers' stocks, xStocks and Ondo, had Pyth prices of their own in December 2026. Of the 24 stocks in the app, 14 did. Backpack's eight, PLTR and GME did not.
- Bitcoin and Ether here are Wormhole's versions. Ether is priced by the original's feed, so if Wormhole failed the vault would not notice, and a thief could sell it worthless ones up to the volume allowance.
- Each approval starts with full allowances.
- Prices must be under ten seconds old. Pyth's public price accounts are often older, so an app has to post a fresh Pyth price before a trade. That part is not built, and fetching those prices needs a paid Pyth plan.
- A trade must spend all of the amount it names, or it is refused.
- The owner cannot be changed, and must be a wallet. Multisigs and other programs cannot approve, withdraw or close, because the vault refuses those calls when they come from inside another program.
- Whoever can upgrade the program can change all of this, and the list of tokens. Give that up, or put it behind a multisig and a delay, before real money goes in.

## What a vault costs

Only rent, and all of it comes back. The vault's account holds 121 bytes, and it needs one ordinary token account for USDC and one for each token it trades. Withdrawing everything closes a token account, and `close` closes the vault. Both send the rent to the owner.

## Deploy it

One command deploys the vault, and the same one updates it. It needs [elan](https://github.com/leanprover/elan) and the [Solana CLI](https://solana.com/docs/intro/installation), and pays and signs with the CLI's own keypair.

```sh
./deploy.sh devnet
```

The program's address is kept in `networks/<network>/program`. Delete that file to deploy a copy of your own. On devnet there is no Jupiter, so trades go through a stand-in and use test tokens that anyone can mint. Pyth charges for fresh signed prices, so devnet's come from [a stand-in](tests/TestPrices.lean) that anyone can post to.

**With a multisig.** Give a [Squads](https://squads.so) vault the upgrade key once:

```sh
MULTISIG=<Squads vault address> ./deploy.sh devnet
```

From then on the command uploads each new version and prints what to paste into Squads for the members to approve, and how they can check that it is the code they reviewed. Use the address of the Squads _vault_. The script refuses the multisig's own address, because the upgrade key would be lost there.

**Then list its tokens.** A new program starts with an empty list. `npm run list` in [infra/kora](../../infra/kora) puts [the app's markets](../../src/instant/program.ts) on devnet's.

On mainnet the script will only deploy with a multisig, and asks first. Read the warning at the top before you do.

## Layout

Read it in this order. Everything the program does is in these files, and each only uses the ones above it.

| Path                                     | Holds                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| [networks](networks)                     | USDC, the exchange, the price source and a listing's wait on mainnet and devnet |
| [Vault/Config.lean](Vault/Config.lean)   | Every other address and ceiling the program trusts                              |
| [Vault/Memory.lean](Vault/Memory.lean)   | Finding accounts, and the program's scratch space                               |
| [Vault/State.lean](Vault/State.lean)     | What a vault stores, and who may act on it                                      |
| [Vault/Call.lean](Vault/Call.lean)       | Calling other programs                                                          |
| [Vault/Listing.lean](Vault/Listing.lean) | The list of tokens                                                              |
| [Vault/Token.lean](Vault/Token.lean)     | Which token accounts are accepted                                               |
| [Vault/Price.lean](Vault/Price.lean)     | Which prices are accepted, and what a trade is worth                            |
| [Vault/Limits.lean](Vault/Limits.lean)   | The loss and volume allowances                                                  |
| [Vault/Swap.lean](Vault/Swap.lean)       | Trading                                                                         |
| [Vault/Owner.lean](Vault/Owner.lean)     | Approving, turning off, withdrawing and closing                                 |
| [Vault.lean](Vault.lean)                 | The entry point                                                                 |
| [Vault/Proofs.lean](Vault/Proofs.lean)   | Everything proven about the files above                                         |

## Check it

Install [elan](https://github.com/leanprover/elan) and [rustup](https://rustup.rs). Each picks up the version pinned here.

```sh
./check.sh
```

The script checks the proofs, compiles and certifies the program, and runs every attack.

Adding a token changes nothing here. [List it](#the-list-of-tokens) instead.
