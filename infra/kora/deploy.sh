#!/bin/sh
# Run Kora on Google Cloud, or update the one that is there. The same command does both:
#
#   GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> ORIGINS=<sites> ./deploy.sh devnet
#
# KORA_KMS_KEY looks like projects/P/locations/L/keyRings/R/cryptoKeys/K/cryptoKeyVersions/1. Kora's own account
# is allowed to sign with that key and nothing else. ORIGINS lists the sites whose pages may ask for trades, such
# as https://example.com,http://localhost:4173. Anyone can reach the gate, but Kora and Redis stay behind it.
set -eu
cd "$(dirname "$0")"

network=${1:-}
[ "$network" = devnet ] || { echo "Usage: ./deploy.sh devnet" >&2 && exit 1; }
region=${GCP_REGION:-us-central1}
ORIGINS=${ORIGINS:?Set ORIGINS}
rpc=${SOLANA_RPC_URL:-https://api.devnet.solana.com}
program=$(cat "../../programs/vault/networks/$network/program")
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
  cloud iam service-accounts create "$name" --display-name="Kora, pays vault network fees on $network"
exists artifacts repositories describe "$name" --location="$region" ||
  cloud artifacts repositories create "$name" --location="$region" --repository-format=docker

patiently cloud kms keys add-iam-policy-binding "${KORA_KMS_KEY%/cryptoKeyVersions/*}" \
  --member="serviceAccount:$account" --role=roles/cloudkms.signerVerifier
# Two secrets that the gate shares with Kora, and the key of the wallet that posts test prices. They are made here
# once and never printed.
for secret in api-key hmac-secret keeper-seed; do
  exists secrets describe "$name-$secret" ||
    openssl rand -hex 32 | tr -d '\n' | cloud secrets create "$name-$secret" --data-file=-
  patiently cloud secrets add-iam-policy-binding "$name-$secret" \
    --member="serviceAccount:$account" --role=roles/secretmanager.secretAccessor
done

# Compiling Kora takes a while, but only happens when its version or settings change.
kora=$(image kora . "Dockerfile kora.toml signers.toml")
mkdir -p build
cp gate.Dockerfile build/Dockerfile
npx --prefix ../.. esbuild server.ts --bundle --platform=node --format=esm --target=node24 --log-level=warning \
  --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url)" \
  --outfile=build/gate.mjs
gate=$(image gate build "Dockerfile gate.mjs")

# Bind the newest version by its number, so that a restart never picks up a different one.
secret() {
  number=$(cloud secrets versions list "$name-$1" --filter=state:enabled --sort-by=~createTime --limit=1 \
    --format='value(name.basename())')
  [ -n "$number" ] || { echo "$name-$1 has no enabled version." >&2 && return 1; }
  echo "$name-$1:$number"
}
api_key=$(secret api-key)
hmac_secret=$(secret hmac-secret)
keeper_seed=$(secret keeper-seed)

# One copy only: its Redis counts each vault's free trades, and starts from zero when it restarts.
# The ^;^ lets ORIGINS hold commas.
shared="KORA_WALLET=$KORA_WALLET;KORA_REDIS_URL=redis://127.0.0.1:6379;SOLANA_RPC_URL=$rpc"
keys="KORA_API_KEY=$api_key,KORA_HMAC_SECRET=$hmac_secret"
cloud run deploy "$name" --region="$region" --service-account="$account" \
  --allow-unauthenticated --min-instances=0 --max-instances=1 \
  --container=gate --image="$gate" --port=8082 --cpu=1 --memory=256Mi --depends-on=kora,redis \
  --set-env-vars="^;^$shared;KORA_URL=http://127.0.0.1:8081;ORIGINS=$ORIGINS" \
  --set-secrets="$keys,KEEPER_SEED=$keeper_seed" \
  --container=kora --image="$kora" --cpu=1 --memory=512Mi --depends-on=redis \
  --set-env-vars="^;^$shared;KORA_KMS_KEY=$KORA_KMS_KEY;VAULT_PROGRAM=$program" \
  --set-secrets="$keys" --startup-probe=tcpSocket.port=8081 \
  --container=redis --image="$redis" --cpu=1 --memory=256Mi --args="--save," \
  --startup-probe=tcpSocket.port=6379

cloud run services describe "$name" --region="$region" --format='value(status.url)'
