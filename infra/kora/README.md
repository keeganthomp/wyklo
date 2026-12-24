# Free trades with Kora

[Kora](https://github.com/solana-foundation/kora) 3.1 pays Solana's network fee for trades from a [trading vault](../../programs/vault), so nobody needs SOL for fees. It holds one **fee wallet** and nothing that belongs to users.

> For local and devnet use. Nothing in the app calls it yet.

## Fee wallet

Wyklo's fee wallet is `9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ`. Its key was made in Google Cloud KMS and cannot be exported. Kora does not use it yet, so do not send it real SOL.

To check its balance:

```sh
KORA_WALLET=9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ SOLANA_RPC_URL=<url> npm run wallet
```

This prints the address to send SOL to, its balance and about how many trades that covers. Send SOL to it from any wallet. It keeps no more than you put in, so a week's worth is a sensible balance and also the most that could ever be lost.

## Why it is hard to game

A transaction passes three checks. Each one alone keeps the fee wallet's SOL from going anywhere but fees.

1. **[sponsor.ts](sponsor.ts)**, in Wyklo's server, accepts one trade worth at least 1 USDC, or one log out. The vault's own trading key must have signed it, and each is paid for once.
2. **[kora.toml](kora.toml)** refuses any transaction that uses the fee wallet for something other than the fee, skips the vault, pays a high priority fee or would fail. It allows 100 a day for each vault.
3. **The vault** refuses to pass any account that signed the transaction to an exchange.

What is left is waste. Someone with a funded vault can make 100 pointless trades a day, which costs at most 0.006 SOL a day and earns them nothing. Creating a vault, approving a key and withdrawing are paid by the owner's wallet, so withdrawals never depend on Kora.

## Deploy it to devnet

One command runs Kora on Google Cloud, and updates it later:

```sh
GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> ./deploy.sh devnet
```

It needs `gcloud`, signed in, and an Ed25519 signing key in Google Cloud KMS. Kora gets its own account, which may sign with that key and read its own two secrets, and nothing else. Only accounts you allow can call it. It takes the vault's address from [programs/vault/networks](../../programs/vault/networks), so [deploy the vault](../../programs/vault/README.md) first.

The first run compiles Kora, which takes a while. Kora shuts down when nobody uses it, and its count of free trades starts again from zero. Mainnet needs a lasting Redis for that count, so the command does not offer it yet.

## Run it yourself

Install Kora with `cargo install kora-cli --version 3.1.0 --locked`. It also needs Redis, shared by every copy of Kora, to count trades.

1. Deploy the vault to devnet and put its address in `kora.toml` in place of `VAULT_PROGRAM`. Kora will not start without it.
2. Create an Ed25519 signing key in Google Cloud KMS, or use the one above. Let the account Kora runs as sign with that key only, by granting it `roles/cloudkms.signerVerifier` on the key and not on the project.
3. Set these from a secret store:

| Variable                           | Holds                                       |
| ---------------------------------- | ------------------------------------------- |
| `KORA_KMS_KEY`, `KORA_WALLET`      | The KMS key's name and its Solana address   |
| `KORA_API_KEY`, `KORA_HMAC_SECRET` | Two secrets shared with Wyklo's server only |
| `KORA_REDIS_URL`                   | Redis                                       |

```sh
kora --config kora.toml --rpc-url "$SOLANA_RPC_URL" rpc start --signers-config signers.toml
```

Keep Kora private, reachable by Wyklo's server alone. Alert on the fee wallet balance it reports at `/metrics`.

## Test it

Build the vault first with [check.sh](../../programs/vault/check.sh), and have `kora` and `redis-server` on your path. The tests start a local Solana with [Surfpool](https://github.com/solana-foundation/surfpool), a fresh Kora with these settings and made-up keys, then try to drain it.

```sh
npm ci --ignore-scripts
npm test
```

`npm run test:jupiter` trades a vault through the real Jupiter on a local copy of mainnet. It needs the internet, reads mainnet and never sends to it. Run it after changing what the vault gives the exchange.

`npm run test:devnet` opens a vault on devnet, then buys, sells, tries a terrible trade, logs out and withdraws, with a local Kora paying. Set `PAYER` to a keypair file with about 0.05 devnet SOL.
