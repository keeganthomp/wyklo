# Trading vault

A Solana program, written in [Lean 4](https://lean-lang.org), that lets someone trade from the browser without a popup on every order and without giving the browser their money.

Each person has their own vault at an address derived from their wallet. Their wallet, the **owner**, is the only key that can withdraw. A **trading key** kept in the browser can only trade the [listed tokens](Vault/Config.lean) for USDC, within limits the owner set. There is no admin key, no shared pool and no settings account.

> **Not ready for real money.** It is a prototype for local and devnet use. No one outside the project has audited it, and the compiler it depends on is new and unaudited too.

## What each key can do

There are five instructions, and this is all of them.

| Instruction                                            | Owner | Trading key | Anyone else | Compute units |
| ------------------------------------------------------ | :---: | :---------: | :---------: | ------------: |
| `approve` a trading key, and open the vault if need be |  Yes  |             |             |    513, 1,708 |
| `revoke` it, which turns trading off                   |  Yes  |     Yes     |             |           198 |
| `withdraw` any token, only to the owner                |  Yes  |             |             |         1,622 |
| `close` the vault and get its rent back                |  Yes  |             |             |           275 |
| `swap` a token for USDC or back                        |       |     Yes     |             |         4,453 |

The cost of a swap leaves out the exchange's own. Withdrawing needs no price, no exchange, no server and not even an open vault, so none of them can block it.

## If a trading key is stolen

A key that cannot withdraw can still try to lose money on purpose by trading at terrible prices against itself. So the vault does not trust the trade. For every swap it:

1. Reads fresh prices of the token and USDC from Pyth, and counts what it holds, before the exchange runs.
2. Approves the trading key to spend exactly the amount being sold, from one token account. The exchange gets the trading key's signature and never the vault's.
3. Counts what it holds again, ignoring what the exchange reported, and refuses the trade if anything is left approved or anyone else has a say over either account.
4. Takes any shortfall from a loss allowance that refills steadily over a day. Once it is spent, trades that lose value are refused.

The owner sets the allowances and an expiry when approving the key. The program caps them at a $1,000 loss and $1 million of volume a day, for seven days.

## What is proven, tested and assumed

**Proven** in [Vault/Proofs](Vault/Proofs), about the very functions the program is compiled from, for every possible input and with no axioms but Lean's own. Read the statements from the top:

| Theorem                                                          | Says                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`entrypoint_ok`](Vault/Proofs/Owner.lean)                       | If the program succeeded, one of the five instructions did. There is no other way in.                                                                                                                                                  |
| [`withdraw_ok`](Vault/Proofs/Owner.lean)                         | The owner signed, their wallet showed it, and the money went to a token account they hold.                                                                                                                                             |
| [`approve_ok`, `revoke_ok`, `close_ok`](Vault/Proofs/Owner.lean) | Who must have signed each, and what it left behind.                                                                                                                                                                                    |
| [`swap_ok`](Vault/Proofs/Trading.lean)                           | An unexpired trading key signed, both prices were good, the exchange was called once and without the vault's signature, no one else was left with a say over either token account, and the measured change came out of the allowances. |
| [`stolen_key_loss_bounded`](Vault/Proofs/Limits.lean)            | Whatever trades a thief makes, they cost at most one loss cap, plus one for each day, plus the error in the prices times the volume the limits allow.                                                                                  |
| [`valueHigh_covers`, `valueLow_covers`](Vault/Proofs/Price.lean) | If the true prices are in the range Pyth gave, a trade is never valued in the thief's favor, to the last unit.                                                                                                                         |

**Certified**: the compiler checks, for this program, that the bytes it wrote do what the Lean source says.

**Tested** in [tests](tests), against the compiled program in a local Solana runtime. The exchange there does [whatever an attacker tells it to](tests/HostileExchange.lean). Take any one check out of the program and a test fails. [Another test](../../infra/kora/tests/jupiter.ts) trades through the real Jupiter on a local copy of mainnet, and [one more](tests/src/costs.rs) fails if an instruction gets dearer.

**Assumed**, and worth attacking first:

- Solana does what [lean-svm](https://github.com/aeyakovenko/lean-svm)'s model of it says, and the compiler's check of its own work is sound. Both are new and unaudited.
- Between two trades, nothing but this program writes to a vault's account. Solana promises that of every account a program owns, and the proof of the total loss takes it as given.
- Pyth and the token programs work as documented. Jupiter is not trusted.

## Known limits

- The loss allowance measures a trade against the price at that moment. It does not protect against the market falling.
- A thief can also gain from a price being up to ten seconds old, on as much volume as the volume allowance permits.
- Bitcoin and Ether here are Wormhole's versions. Ether is priced by the original's feed, so if Wormhole failed the vault would not notice, and a thief could sell it worthless ones up to the volume allowance.
- Each approval starts with full allowances.
- Prices must be under ten seconds old. Pyth's public price accounts are often older, so an app has to post a fresh Pyth price before a trade. That part is not built, and fetching those prices needs a paid Pyth plan.
- A trade must spend all of the amount it names, or it is refused.
- The owner cannot be changed, and must be a wallet. Multisigs and other programs cannot approve, withdraw or close, because the vault refuses those calls when they come from inside another program.
- Whoever can upgrade the program can change all of this. Give that up, or put it behind a multisig and a delay, before real money goes in.

## What a vault costs

Only rent, and all of it comes back. The vault's account holds 177 bytes, and it needs one ordinary token account for USDC and one for each token it trades. Withdrawing everything closes a token account, and `close` closes the vault. Both send the rent to the owner.

## Deploy it

One command deploys the vault, and the same one updates it. It needs [elan](https://github.com/leanprover/elan) and the [Solana CLI](https://solana.com/docs/intro/installation), and pays and signs with the CLI's own keypair.

```sh
./deploy.sh devnet
```

The program's address is kept in `networks/<network>/program`. Delete that file to deploy a copy of your own. On devnet there is no Jupiter, so trades go through a stand-in and use [test tokens](networks/devnet/Network.lean) that anyone can mint. Pyth charges for fresh signed prices, so devnet's come from [a stand-in](tests/TestPrices.lean) that anyone can post to.

**With a multisig.** Give a [Squads](https://squads.so) vault the upgrade key once:

```sh
MULTISIG=<Squads vault address> ./deploy.sh devnet
```

From then on the command uploads each new version and prints what to paste into Squads for the members to approve, and how they can check that it is the code they reviewed. Use the address of the Squads _vault_. The script refuses the multisig's own address, because the upgrade key would be lost there.

On mainnet the script will only deploy with a multisig, and asks first. Read the warning at the top before you do.

## Layout

Read it in this order. Everything the program does is in these files, and each only uses the ones above it.

| Path                                   | Holds                                                       |
| -------------------------------------- | ----------------------------------------------------------- |
| [networks](networks)                   | The tokens, exchange and price source on mainnet and devnet |
| [Vault/Config.lean](Vault/Config.lean) | Every other address, feed and ceiling the program trusts    |
| [Vault/Memory.lean](Vault/Memory.lean) | Finding accounts, and the program's scratch space           |
| [Vault/State.lean](Vault/State.lean)   | What a vault stores, and who may act on it                  |
| [Vault/Call.lean](Vault/Call.lean)     | Calling other programs                                      |
| [Vault/Token.lean](Vault/Token.lean)   | Which token accounts are accepted                           |
| [Vault/Price.lean](Vault/Price.lean)   | Which prices are accepted, and what a trade is worth        |
| [Vault/Limits.lean](Vault/Limits.lean) | The loss and volume allowances                              |
| [Vault/Swap.lean](Vault/Swap.lean)     | Trading                                                     |
| [Vault/Owner.lean](Vault/Owner.lean)   | Approving, turning off, withdrawing and closing             |
| [Vault.lean](Vault.lean)               | The entry point                                             |

## Check it

Install [elan](https://github.com/leanprover/elan) and [rustup](https://rustup.rs). Each picks up the version pinned here.

```sh
./check.sh
```

The script checks the proofs, compiles and certifies the program, and runs every attack.

To add a token, append it to the lists in `Vault/Config.lean`, both files in `networks` and `tests/src/markets.rs`. It needs a Pyth feed for the very same token.
