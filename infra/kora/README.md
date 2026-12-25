# Free trades with Kora

[Kora](https://github.com/solana-foundation/kora) 3.1 pays Solana's network fee for trades from a [trading vault](../../programs/vault), so nobody needs SOL for fees. It holds one **fee wallet** and nothing that belongs to users.

> For local and devnet use. Only a build made for it calls it, never the public app.

## Fee wallet

Wyklo's fee wallet is `9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ`. Its key was made in Google Cloud KMS and cannot be exported. It pays for trades on devnet only, so do not send it real SOL.

To check its balance:

```sh
KORA_WALLET=9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ SOLANA_RPC_URL=<url> npm run wallet
```

This prints the address to send SOL to, its balance and about how many trades that covers. Send SOL to it from any wallet. It keeps no more than you put in, so a week's worth is a sensible balance and also the most that could ever be lost.

## Why it is hard to game

A transaction passes three checks. Each one alone keeps the fee wallet's SOL from going anywhere but fees.

1. **[sponsor.ts](sponsor.ts)**, in Wyklo's server, accepts one trade worth at least 1 USDC, or one log out. The vault's own trading key must have signed it, and each is paid for once.
2. **[kora.toml](kora.toml)** refuses any transaction that uses the fee wallet for something other than the fee, skips the vault, pays a high priority fee or would fail. It allows 100 a day for each vault.
3. **The vault** passes no signature but the trading key's to an exchange, so a trade cannot use the fee wallet's.

What is left is waste. Someone with a funded vault can make 100 pointless trades a day, which costs at most 0.006 SOL a day and earns them nothing. Opening a vault, approving a key and withdrawing are paid by the owner's wallet, so withdrawals never depend on Kora.

## The gate

[server.ts](server.ts) is a small server that sits in front of Kora, and the only part that browsers reach.

- `POST /prices` puts a new price on chain and answers with the accounts that hold it. People who ask within 2.5 seconds share one. They are Jupiter's prices, and nobody signs them, so **this part is only for devnet**.
- `POST /send` hands a transaction to `sponsor.ts` and answers once it is final. One socket to Solana watches everyone's.

If the answer to `/send` never arrives, the app looks for that exact transaction on chain. It never sends an order twice.

## Deploy it to devnet

One command runs the gate, Kora and Redis on Google Cloud, and updates them later:

```sh
GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> ORIGINS=<sites> ./deploy.sh devnet
```

It needs `npm ci` in the top folder and here, `gcloud`, signed in, and an Ed25519 signing key in Google Cloud KMS. Kora gets its own account, which may sign with that key and read its own three secrets, and nothing else. Browsers reach only the gate. The vault's address comes from [programs/vault/networks](../../programs/vault/networks), so [deploy the vault](../../programs/vault/README.md) first.

The first run compiles Kora, which can take an hour. Then send a little devnet SOL to the fee wallet and to the wallet that posts prices, whose address is in the gate's log. It all shuts down when nobody uses it, and the count of free trades starts again from zero. Mainnet needs signed prices and a lasting Redis, so the command does not offer it.

## Add a market on devnet

Add a row to `markets` in [src/instant/program.ts](../../src/instant/program.ts) with a test token's mint, then put it on the vault's list:

```sh
PAYER=<keypair file that can upgrade the vault> npm run list
```

It skips markets that are already there, so run it again whenever that file changes. A vault deployed to a new address needs it once too.

## Run Kora yourself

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

`npm run test:devnet` opens a vault on devnet, then buys, sells, tries a terrible trade, logs out and withdraws, with a local Kora and gate. Set `PAYER` to a keypair file with about 0.05 devnet SOL. To test a deployed gate instead, also set `GATE` to its address and have `http://localhost:4173` in its `ORIGINS`.

## Try the app on devnet

1. Here, run `PAYER=<keypair file> npm run local`. It starts Kora and the gate at `http://127.0.0.1:8787`. With a deployed gate, skip this and use its address below.
2. In the top folder, run `export INSTANT_GATE=http://127.0.0.1:8787`, then `npm run build -- --instant && npm run dev`.
3. Set your wallet to devnet with a little devnet SOL in it, open the app and choose Buy, then **Live**. The deposit screen gives your wallet free test USDC. Its address works on devnet only, so never send real money to it.
