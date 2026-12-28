#!/bin/sh
# Check the proofs, compile and certify the program, and attack it. Needs elan (or Lean 4.36.0) and Rust 1.97.1.
set -eu
cd "$(dirname "$0")"
mkdir -p build
lake build Vault Vault.Proofs HostileExchange TestPrices TransferHook Impostor
lake --file=lakefile.devnet.toml build Vault
# --certify proves that these very bytes do what the Lean source says, or fails.
lake exe lean-svm build Vault Vault.entrypoint -o build/vault.so --certify
lake exe lean-svm build HostileExchange HostileExchange.entrypoint -o build/hostile_exchange.so
lake exe lean-svm build TestPrices TestPrices.entrypoint -o build/test_prices.so
lake exe lean-svm build TransferHook TransferHook.entrypoint -o build/transfer_hook.so
lake exe lean-svm build Impostor Impostor.entrypoint -o build/impostor.so
# Devnet's version, which the app and infra/kora are tested against. The compiler looks in the current folder's .lake
# first, which has mainnet's build, so run it from elsewhere.
mkdir -p build/devnet
(cd build/devnet && lake --dir=../.. --file=lakefile.devnet.toml env \
  ../../.lake/packages/lean-svm/.lake/build/bin/lean-svm build Vault Vault.entrypoint -o vault.so --certify)
cd tests && cargo test --locked
