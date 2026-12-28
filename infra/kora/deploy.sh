#!/bin/sh
# Run Kora on Google Cloud, or update the one that is there. The same command does both:
#
#   GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> ORIGINS=<sites> ./deploy.sh devnet
#   GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> CALLER=<account> ./deploy.sh mainnet
#
# KORA_KMS_KEY looks like projects/P/locations/L/keyRings/R/cryptoKeys/K/cryptoKeyVersions/1. Kora's own account
# is allowed to sign with that key and nothing else.
#
# On devnet a gate stands in front, which anyone can reach. ORIGINS lists the sites whose pages may ask for trades,
# such as https://example.com,http://localhost:4173. On mainnet there is no gate, and only CALLER, the service
# account that Wyklo's server runs as, can reach Kora. It needs SOLANA_RPC_URL_SECRET too, the name of a secret with
# an RPC address in it.
set -eu
cd "$(dirname "$0")"

network=${1:-}
region=${GCP_REGION:-us-central1}
# The vault's address, once it is on this network.
program=$(cat "../../programs/vault/networks/$network/program" 2>/dev/null || true)
case $network in
  devnet)
    ORIGINS=${ORIGINS:?Set ORIGINS}
    rpc=${SOLANA_RPC_URL:-https://api.devnet.solana.com}
    paid=$program
    secrets="api-key hmac-secret keeper-seed"
    ;;
  mainnet)
    CALLER=${CALLER:?Set CALLER}
    SOLANA_RPC_URL_SECRET=${SOLANA_RPC_URL_SECRET:?Set SOLANA_RPC_URL_SECRET}
    # Jupiter, and the vault as soon as it has an address.
    paid="JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4${program:+\", \"$program}"
    secrets="api-key hmac-secret"
    ;;
  *) echo "Usage: ./deploy.sh devnet|mainnet" >&2 && exit 1 ;;
esac
# Every market made by Solana's newer token program, which is what stocks use. Deploy again after adding one.
tokens=$(node --input-type=module --eval "
  import { assets } from '../../src/market/assets.ts'
  const newer = Object.values(assets).filter((asset) => asset.token2022)
  console.log(newer.map((asset) => asset.mint).join('\", \"'))")
name=kora-$network
account=$name@$GCP_PROJECT.iam.gserviceaccount.com
images=$region-docker.pkg.dev/$GCP_PROJECT/$name
# redis:8-alpine, pinned like every other image so that a deploy never picks up a new one unseen.
redis=redis@sha256:7c001f908c1ff6b7cb87fabf75dce17abea4de0f4a4a1e26d94a43a7c2a4ddb2

cloud() { gcloud --project="$GCP_PROJECT" --quiet "$@"; }
exists() { cloud "$@" >/dev/null 2>&1; }
# Google can take a minute to notice something it has just made.
patiently() {
  for _ in 1 2 3 4 5 6; do
    "$@" >/dev/null 2>&1 && return
    sleep 15
  done
  "$@" >/dev/null
}
# Build the folder $2 as $1, unless an image with the same contents is there. Prints the image.
image() {
  tag=$(cd "$2" && cat $3 | openssl dgst -sha256 | sed 's/.*= *//' | cut -c1-12)
  exists artifacts docker images describe "$images/$1:$tag" ||
    cloud builds submit "$2" --tag="$images/$1:$tag" --timeout=90m >&2
  echo "$images/$1:$tag"
}

cloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudkms.googleapis.com
exists iam service-accounts describe "$account" ||
  cloud iam service-accounts create "$name" --display-name="Kora, pays network fees on $network"
exists artifacts repositories describe "$name" --location="$region" ||
  cloud artifacts repositories create "$name" --location="$region" --repository-format=docker

patiently cloud kms keys add-iam-policy-binding "${KORA_KMS_KEY%/cryptoKeyVersions/*}" \
  --member="serviceAccount:$account" --role=roles/cloudkms.signerVerifier
# Two secrets that Kora shares with whoever may call it, and on devnet the key of the wallet that posts test prices.
# They are made here once and never printed.
for secret in $secrets; do
  exists secrets describe "$name-$secret" ||
    openssl rand -hex 32 | tr -d '\n' | cloud secrets create "$name-$secret" --data-file=-
  patiently cloud secrets add-iam-policy-binding "$name-$secret" \
    --member="serviceAccount:$account" --role=roles/secretmanager.secretAccessor
done

# Compiling Kora takes a while, but only happens when its version or settings change.
kora=$(image kora . "Dockerfile kora.toml signers.toml")

# Bind the newest version by its number, so that a restart never picks up a different one.
pin() {
  number=$(cloud secrets versions list "$1" --filter=state:enabled --sort-by=~createTime --limit=1 \
    --format='value(name.basename())')
  [ -n "$number" ] || { echo "$1 has no enabled version." >&2 && return 1; }
  echo "$1:$number"
}
api_key=$(pin "$name-api-key")
hmac_secret=$(pin "$name-hmac-secret")

# One copy only: its Redis counts free trades, and starts from zero when it restarts.
keys="KORA_API_KEY=$api_key,KORA_HMAC_SECRET=$hmac_secret"
wallet="KORA_WALLET=$KORA_WALLET;KORA_REDIS_URL=redis://127.0.0.1:6379"
settings="$wallet;KORA_KMS_KEY=$KORA_KMS_KEY;PAID_PROGRAMS=$paid;NEWER_TOKENS=$tokens"
run() {
  cloud run deploy "$name" --region="$region" --service-account="$account" --min-instances=0 --max-instances=1 "$@" \
    --container=redis --image="$redis" --cpu=1 --memory=256Mi --args="--save," \
    --startup-probe=tcpSocket.port=6379
}

if [ "$network" = mainnet ]; then
  # The server and Kora have to agree on both secrets.
  for secret in $secrets; do
    patiently cloud secrets add-iam-policy-binding "$name-$secret" \
      --member="serviceAccount:$CALLER" --role=roles/secretmanager.secretAccessor
  done
  patiently cloud secrets add-iam-policy-binding "$SOLANA_RPC_URL_SECRET" \
    --member="serviceAccount:$account" --role=roles/secretmanager.secretAccessor
  rpc_url=$(pin "$SOLANA_RPC_URL_SECRET")
  run --no-allow-unauthenticated \
    --container=kora --image="$kora" --port=8081 --cpu=1 --memory=512Mi --depends-on=redis \
    --set-env-vars="^;^$settings" --set-secrets="$keys,SOLANA_RPC_URL=$rpc_url"
  patiently cloud run services add-iam-policy-binding "$name" --region="$region" \
    --member="serviceAccount:$CALLER" --role=roles/run.invoker
else
  mkdir -p build
  cp gate.Dockerfile build/Dockerfile
  npx --prefix ../.. esbuild server.ts --bundle --platform=node --format=esm --target=node24 --log-level=warning \
    --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" \
    --outfile=build/gate.mjs
  gate=$(image gate build "Dockerfile gate.mjs")
  keeper_seed=$(pin "$name-keeper-seed")
  # The ^;^ lets ORIGINS hold commas.
  run --allow-unauthenticated \
    --container=gate --image="$gate" --port=8082 --cpu=1 --memory=256Mi --depends-on=kora,redis \
    --set-env-vars="^;^$wallet;SOLANA_RPC_URL=$rpc;KORA_URL=http://127.0.0.1:8081;ORIGINS=$ORIGINS" \
    --set-secrets="$keys,KEEPER_SEED=$keeper_seed" \
    --container=kora --image="$kora" --cpu=1 --memory=512Mi --depends-on=redis \
    --set-env-vars="^;^$settings;SOLANA_RPC_URL=$rpc" --set-secrets="$keys" \
    --startup-probe=tcpSocket.port=8081
fi

cloud run services describe "$name" --region="$region" --format='value(status.url)'
