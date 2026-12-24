FROM rust:1.97.1-bookworm AS build
RUN cargo install kora-cli --version 3.1.0 --locked --root /kora

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 && rm -rf /var/lib/apt/lists/*
COPY --from=build /kora/bin/kora /usr/local/bin/kora
WORKDIR /kora
COPY kora.toml signers.toml ./
USER nobody
CMD ["sh", "-c", "sed \"s/VAULT_PROGRAM/$VAULT_PROGRAM/\" kora.toml > /tmp/kora.toml && exec kora --config /tmp/kora.toml --rpc-url \"$SOLANA_RPC_URL\" rpc start --signers-config signers.toml -p 8081"]
