# Free trades with Kora

[Kora](https://github.com/solana-foundation/kora) 3.1 pays Solana's network fee for trades, from a [trading vault](../../programs/vault) or from [someone's own wallet](../../docs/live-trading.md#when-wyklo-pays-the-network-fee), so nobody needs SOL for fees. It holds one **fee wallet** and nothing that belongs to users.

> Off until a server is told to use it. The vault is on devnet only, so on mainnet Kora pays for wallets, and for the vault once it has an address there.

## Fee wallet

Wyklo's devnet fee wallet is `9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ`. Its key was made in Google Cloud KMS and cannot be exported. It pays for trades on devnet only, so do not send it real SOL.

To check its balance:

```sh
KORA_WALLET=9sZbPk5D2W7D5jGA6wDwsU9cFvtQywSeeL2Dn12GGosQ SOLANA_RPC_URL=<url> npm run wallet
```

This prints the address to send SOL to, its balance and about how many trades that covers. Send SOL to it from any wallet. It keeps no more than you put in, so a week's worth is a sensible balance and also the most that could ever be lost.

## Why it is hard to game

A vault's transaction passes three checks.

1. **[sponsor.ts](sponsor.ts)**, in Wyklo's server, accepts one trade worth at least 1 USDC, or one log out. The vault's own trading key must have signed it, and each is paid for once.
2. **[kora.toml](kora.toml)** refuses any transaction that sends the fee wallet's SOL or tokens anywhere, trades nothing, costs more than 0.0011 SOL or would fail. The one thing it lets the fee wallet do is open a token account. It allows 100 a day for each vault or wallet.
3. **The vault** passes no signature but the trading key's to an exchange, so a trade cannot use the fee wallet's.

What is left is waste. Someone with a funded vault can make 100 pointless trades a day, which costs at most 0.021 SOL a day and earns them nothing. Opening a vault, approving a key and withdrawing are paid by the owner's wallet, so withdrawals never depend on Kora.

A wallet's order is checked by [server/trading/sponsor.ts](../../server/trading/sponsor.ts) and then by `kora.toml`. Kora alone would pay to open an account for anyone, which can be closed for a small profit, so only Wyklo's server may reach it. That server passes on nothing but orders it got from Jupiter itself, and [limits how many accounts](../../docs/live-trading.md#when-wyklo-pays-the-network-fee) it pays to open each day.

What a person can waste is again 100 orders a day, which costs at most 0.021 SOL and earns nothing. People can earn from the accounts opened for them, but those cost at most about 0.04 SOL a day for each of Wyklo's servers, and 0.06 on its first. Someone with many wallets can waste more. The fee wallet's balance is the most that can be lost, and once it runs low people's own wallets pay.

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

The first run compiles Kora, which can take an hour. Then send a little devnet SOL to the fee wallet and to the wallet that posts prices, whose address is in the gate's log. It all shuts down when nobody uses it, and the count of free trades starts again from zero.

## Deploy it to mainnet

The same command runs Kora and Redis for real orders, with no gate. It is private: only the account that Wyklo's server runs as can reach it.

```sh
GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> CALLER=<server's service account> \
  SOLANA_RPC_URL_SECRET=<secret holding an RPC address> ./deploy.sh mainnet
```

Use a new key, not devnet's. Then send the fee wallet some SOL and [tell the server to cover fees](../gcp/README.md#real-orders). An ordinary order costs 0.00001 SOL plus a priority fee of at most 0.0002, so 0.1 SOL covers from about 450 to several thousand. The first buy of a token costs about 0.0008 more.

Kora sleeps when nobody trades, and the first person after that pays their own fee for a few seconds while it wakes. The count of free trades then starts again from zero. Run the command again after adding a stock, because Kora only signs for the newer kind of token when it is on its list. Vault trades need signed prices and a lasting Redis before they can use it.

## Add a market on devnet

Add a row to `markets` in [src/instant/program.ts](../../src/instant/program.ts) with a test token's mint, then put it on the vault's list:

```sh
PAYER=<keypair file that can upgrade the vault> npm run list
```

It skips markets that are already there, so run it again whenever that file changes. A vault deployed to a new address needs it once too.

## Run Kora yourself

Install Kora with `cargo install kora-cli --version 3.1.0 --locked`. It also needs Redis, shared by every copy of Kora, to count trades.

1. Deploy the vault to devnet and put its address in `kora.toml` in place of `PAID_PROGRAMS`, and set `allowed_tokens` to `[]`. Kora will not start without the address.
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

Keep Kora private, reachable by Wyklo's server alone. That server watches the fee wallet's balance, and an [alert](../gcp/README.md#outage-and-error-alerts) emails you when it is low.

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
