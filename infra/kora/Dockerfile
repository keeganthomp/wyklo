FROM rust:1.97.1-bookworm@sha256:0e2bcaef56d041a486784e54104a81aebe0da44bd03019bd70bc0401e42e4a97 AS build
RUN cargo install kora-cli --version 3.1.0 --locked --root /kora

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 && rm -rf /var/lib/apt/lists/*
COPY --from=build /kora/bin/kora /usr/local/bin/kora
WORKDIR /kora
COPY kora.toml signers.toml ./
USER nobody
CMD ["sh", "-c", "sed \"s/PAID_PROGRAMS/$PAID_PROGRAMS/; s/NEWER_TOKENS/$NEWER_TOKENS/\" kora.toml > /tmp/kora.toml && exec kora --config /tmp/kora.toml --rpc-url \"$SOLANA_RPC_URL\" rpc start --signers-config signers.toml -p 8081"]
