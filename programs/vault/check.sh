#!/bin/sh
# Check the proofs, compile the program, and attack it. Needs elan (or Lean 4.36.0) and Rust 1.97.1.
set -eu
cd "$(dirname "$0")"
mkdir -p build
lake build Vault Vault.Proofs HostileExchange TestPrices
lake --file=lakefile.devnet.toml build Vault
lake exe lean-svm build Vault Vault.entrypoint -o build/vault.so
lake exe lean-svm build HostileExchange HostileExchange.entrypoint -o build/hostile_exchange.so
lake exe lean-svm build TestPrices TestPrices.entrypoint -o build/test_prices.so
cd tests && cargo test --locked
