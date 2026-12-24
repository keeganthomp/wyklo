#!/bin/sh
# Run Kora privately on Google Cloud, or update the one that is there. The same command does both:
#
#   GCP_PROJECT=<project> KORA_WALLET=<address> KORA_KMS_KEY=<key version name> ./deploy.sh devnet
#
# KORA_KMS_KEY looks like projects/P/locations/L/keyRings/R/cryptoKeys/K/cryptoKeyVersions/1. Kora's own account
# is allowed to sign with that key and nothing else.
set -eu
cd "$(dirname "$0")"

network=${1:-}
[ "$network" = devnet ] || { echo "Usage: ./deploy.sh devnet" >&2 && exit 1; }
region=${GCP_REGION:-us-central1}
rpc=${SOLANA_RPC_URL:-https://api.devnet.solana.com}
program=$(cat "../../programs/vault/networks/$network/program")
name=kora-$network
account=$name@$GCP_PROJECT.iam.gserviceaccount.com
image=$region-docker.pkg.dev/$GCP_PROJECT/$name/kora
redis=redis:8-alpine

cloud() { gcloud --project="$GCP_PROJECT" --quiet "$@"; }
exists() { cloud "$@" >/dev/null 2>&1; }

cloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudkms.googleapis.com
exists iam service-accounts describe "$account" ||
  cloud iam service-accounts create "$name" --display-name="Kora, pays vault network fees on $network"
exists artifacts repositories describe "$name" --location="$region" ||
  cloud artifacts repositories create "$name" --location="$region" --repository-format=docker

cloud kms keys add-iam-policy-binding "${KORA_KMS_KEY%/cryptoKeyVersions/*}" \
  --member="serviceAccount:$account" --role=roles/cloudkms.signerVerifier >/dev/null
# Two secrets that Wyklo's server shares with Kora. They are made here once and never printed.
for secret in api-key hmac-secret; do
  exists secrets describe "$name-$secret" ||
    openssl rand -hex 32 | tr -d '\n' | cloud secrets create "$name-$secret" --data-file=-
  cloud secrets add-iam-policy-binding "$name-$secret" \
    --member="serviceAccount:$account" --role=roles/secretmanager.secretAccessor >/dev/null
done

# Compiling Kora takes a while, so only build when its version or settings change.
tag=$(cat Dockerfile kora.toml signers.toml | openssl dgst -sha256 | sed 's/.*= *//' | cut -c1-12)
exists artifacts docker images describe "$image:$tag" ||
  cloud builds submit . --tag="$image:$tag" --machine-type=e2-highcpu-8 --timeout=30m

# One copy only: its Redis counts each vault's free trades, and starts from zero when Kora restarts.
cloud run deploy "$name" --region="$region" --service-account="$account" \
  --no-allow-unauthenticated --min-instances=0 --max-instances=1 \
  --container=kora --image="$image:$tag" --port=8081 --cpu=1 --memory=512Mi --depends-on=redis \
  --set-env-vars="KORA_WALLET=$KORA_WALLET,KORA_KMS_KEY=$KORA_KMS_KEY,KORA_REDIS_URL=redis://127.0.0.1:6379,SOLANA_RPC_URL=$rpc,VAULT_PROGRAM=$program" \
  --set-secrets="KORA_API_KEY=$name-api-key:latest,KORA_HMAC_SECRET=$name-hmac-secret:latest" \
  --container=redis --image="$redis" --cpu=1 --memory=256Mi --args="--save," \
  --startup-probe=tcpSocket.port=6379

cloud run services describe "$name" --region="$region" --format='value(status.url)'
