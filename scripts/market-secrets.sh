#!/usr/bin/env bash
# Store the market data keys and bind them to the Paper service. Run it once, or
# again to rotate a key: PROJECT=my-project bash scripts/market-secrets.sh
# The serving revision stays as it is. The next release picks up the new settings.
set -euo pipefail
: "${PROJECT:?Set PROJECT to the Google Cloud project ID}"
region=us-central1
g() { gcloud "$@" --project="$PROJECT" --quiet; }

# Keep keys out of the terminal, shell history and process list.
ask() {
  local value
  read -rsp "$1 API key: " value </dev/tty
  echo >&2
  [[ "$value" =~ ^[A-Za-z0-9_-]{16,}$ ]] || { echo "That doesn't look like a key." >&2; return 1; }
  printf %s "$value"
}
check() {
  curl -fsS --max-time 15 -o /dev/null --config - || { echo "$1 rejected that key." >&2; return 1; }
}
store() {
  g secrets describe "$1" >/dev/null 2>&1 || g secrets create "$1" --replication-policy=automatic >/dev/null
  g secrets add-iam-policy-binding "$1" --member="serviceAccount:$account" \
    --role=roles/secretmanager.secretAccessor >/dev/null
  g secrets versions add "$1" --data-file=- --format='value(name.basename())'
}

account=$(g run services describe wyklo --region="$region" \
  --format='value(spec.template.spec.serviceAccountName)')
[[ "$account" == *@*.gserviceaccount.com ]] || { echo "Could not find the runtime account." >&2; exit 1; }

helius=$(ask Helius)
check Helius <<<"url = \"https://mainnet.helius-rpc.com/?api-key=$helius\"
header = \"content-type: application/json\"
data = \"{\\\"jsonrpc\\\":\\\"2.0\\\",\\\"id\\\":1,\\\"method\\\":\\\"getSlot\\\"}\""
birdeye=$(ask Birdeye)
now=$(date +%s)
sol=So11111111111111111111111111111111111111112
check Birdeye <<<"url = \"https://public-api.birdeye.so/defi/v3/ohlcv?address=$sol&type=15m&time_from=$((now - 3600))&time_to=$now\"
header = \"X-API-KEY: $birdeye\"
header = \"x-chain: solana\""

helius_version=$(printf %s "$helius" | store wyklo-helius-api-key)
birdeye_version=$(printf %s "$birdeye" | store wyklo-birdeye-api-key)
# Each viewer holds a price stream open, so allow many long requests per instance.
g run services update wyklo --region="$region" --no-traffic --concurrency=1000 --timeout=3600 \
  --update-secrets="HELIUS_API_KEY=wyklo-helius-api-key:$helius_version,BIRDEYE_API_KEY=wyklo-birdeye-api-key:$birdeye_version"
echo "Keys stored. The next release will use them."
