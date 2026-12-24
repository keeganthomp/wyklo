# Trading vault

A Solana program, written in [Lean 4](https://lean-lang.org), that lets someone trade from the browser without a popup on every order and without giving the browser their money.

Each person has their own vault at an address derived from their wallet. Their wallet, the **owner**, is the only key that can withdraw. A **trading key** kept in the browser can only trade the [listed markets](Vault/Markets.lean) for USDC, within limits the owner set. There is no admin key, no shared pool and no settings account.

> **Not ready for real money.** It is a prototype for local and devnet use. No one outside the project has audited it, and the compiler it depends on is new and unaudited too.

## What each key can do

| Instruction                 | Owner | Trading key | Anyone else |
| --------------------------- | :---: | :---------: | :---------: |
| Create a vault              |  Yes  |             |             |
| Approve a trading key       |  Yes  |             |             |
| Turn trading off            |  Yes  |     Yes     |             |
| Withdraw, only to the owner |  Yes  |             |             |
| Trade a market for USDC     |       |     Yes     |             |

Withdrawing needs no price, no exchange and no server, so none of them can block it.

## If a trading key is stolen

A key that cannot withdraw can still try to lose money on purpose by trading at terrible prices against itself. So the vault does not trust the trade. For every swap it:

1. Reads fresh prices of the token and USDC from Pyth before the exchange runs.
2. Moves only the amount being sold into an escrow. The exchange gets a signature for that escrow and never for the vault.
3. Takes back whatever was not spent and counts its own balances, ignoring what the exchange reported.
4. Takes any shortfall from a loss allowance that refills slowly. Once it is spent, trades that lose value are refused.

The owner sets the allowances and an expiry when approving the key. The program caps them at a $1,000 loss allowance, $1 million of volume and seven days. An allowance takes at least a day to refill.

## What is proven, tested and assumed

**Proven** in [Vault/Proofs](Vault/Proofs), about the Lean source:

- Over any sequence of trades, the total charged as lost is at most the loss cap plus what has refilled.
- Every swap that succeeds ends by charging those limits.
- Swaps need the trading key, and approvals and withdrawals need the owner, for every possible input.
- Price arithmetic always rounds against the trader.

**Tested** in [tests](tests), against the compiled program in a local Solana runtime. The exchange there does [whatever an attacker tells it to](tests/HostileExchange.lean). The tests cover theft, bad prices, account substitution, copies of vaults, replays of limits and withdrawals. [Another test](../../infra/kora/tests/jupiter.ts) trades through the real Jupiter on a local copy of mainnet.

**Assumed**, and worth attacking first:

- The Lean to Solana compiler is correct. The proofs cover the source, not the compiled program.
- The amounts passed to the proven limit check are the real change in the vault's balances. Tests and review cover that link. No proof does.
- Pyth, the token programs and Solana itself work as documented. Jupiter is not trusted.

## Known limits

- The loss allowance measures a trade against the price at that moment. It does not protect against the market falling.
- A thief can also gain from a price being up to ten seconds old, on as much volume as the volume allowance permits.
- Bitcoin and Ether here are Wormhole's versions, priced by feeds for the originals. If Wormhole failed, the vault would not notice, and a thief could sell it worthless ones up to the volume allowance.
- Each approval starts with full allowances.
- Prices must be under ten seconds old. Pyth's public price accounts are often older, so an app has to post a fresh Pyth price before a trade. That part is not built.
- A vault stays open. Its rent, and that of its token accounts, is not returned. It needs two accounts for USDC and two for each token it trades.
- The owner cannot be changed, and must be a wallet. Multisigs and other programs cannot approve or withdraw, because the vault refuses those calls when they come from inside another program.
- Whoever can upgrade the program can change all of this. Give that up, or put it behind a multisig and a delay, before real money goes in.

## Layout

| Path                                       | Holds                                                    |
| ------------------------------------------ | -------------------------------------------------------- |
| [Vault.lean](Vault.lean)                   | Entry point                                              |
| [Vault/Config.lean](Vault/Config.lean)     | Every address and ceiling the program trusts             |
| [Vault/Markets.lean](Vault/Markets.lean)   | What can be traded, and the price feed for each          |
| [Vault/Instructions](Vault/Instructions)   | One file per action                                      |
| [Vault/Limits.lean](Vault/Limits.lean)     | The loss and volume allowances                           |
| [Vault/Exchange.lean](Vault/Exchange.lean) | What the exchange is given                               |
| [Vault/Price.lean](Vault/Price.lean)       | Which prices are accepted                                |
| [Vault/Caller.lean](Vault/Caller.lean)     | Why another app cannot hide a withdrawal in its own call |

## Check it

Install [elan](https://github.com/leanprover/elan) and [rustup](https://rustup.rs). Each picks up the version pinned here.

```sh
./check.sh
```

To add a market, add it to `Vault/Markets.lean` and `tests/src/markets.rs`. It needs a Pyth feed for the very same token.

The script checks the proofs, compiles the program and runs every attack.
