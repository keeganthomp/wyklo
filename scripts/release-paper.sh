#!/usr/bin/env bash
# Update one pre-provisioned Paper service. Public access and IAM stay outside CD.
set -euo pipefail
: "${PROJECT:?}" "${SERVICE_URL:?}" "${GH_TOKEN:?}" "${WYKLO_ID_TOKEN:?}" "${WYKLO_EDGE_KEY:?}"
region=us-central1
registry="$region-docker.pkg.dev"
image="$registry/$PROJECT/releases/wyklo"
tag="$image:$GITHUB_SHA-$GITHUB_RUN_ATTEMPT"
suffix="g$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
revision="wyklo-$suffix"
[[ "$SERVICE_URL" =~ ^https://[a-z0-9][a-z0-9.-]*\.run\.app$ ]]
candidate="https://candidate---${SERVICE_URL#https://}"

# A newer push releases this commit too, so being overtaken ends the run without failing it.
current_main() {
  local latest
  latest=$(gh api "repos/$GITHUB_REPOSITORY/branches/main" --jq .commit.sha)
  [[ "$latest" =~ ^[a-f0-9]{40}$ ]] || { echo "Could not read main. Stopping release." >&2; return 1; }
  [[ "$latest" == "$GITHUB_SHA" ]] || { echo "::notice::Not deployed. main has moved to $latest."; exit 0; }
}
service() {
  local action=$1
  shift
  gcloud run services "$action" "${name:-wyklo}" --project="$PROJECT" --region="$region" --quiet "$@"
}
snapshot() {
  # Return only the serving revision. The sole allowed tag is our zero-traffic candidate during staging.
  service describe --format=json | jq -er --arg url "$SERVICE_URL" --arg tagUrl "${1:-}" --arg name "$revision" '
    select(.status.url == $url)
    | select(.metadata.annotations |
        .["run.googleapis.com/maxScale"] == "2" and
        .["run.googleapis.com/ingress"] == "all" and
        (.["run.googleapis.com/invoker-iam-disabled"] // "false") == "false")
    | select(.spec.template.spec |
        .containerConcurrency == 1000 and .timeoutSeconds == 3600 and (.containers | length) == 1)
    | select(.spec.template.spec.containers[0].env |
        def pinned(key): any(.name == key and .value == null and
          (.valueFrom.secretKeyRef | (.name | type == "string" and length > 0) and
            (.key | type == "string" and test("^[1-9][0-9]*$"))));
        def alerts: any(.name == "ALERTS_PUBLIC_KEY" and .valueFrom == null and
          (.value | type == "string" and length == 87 and test("^B[A-Za-z0-9_-]{86}$")));
        def relay: any(.name == "RELAY_KEY");
        def live: any(.name == "LIVE_TRADING" and .value == "true");
        def value(key; pattern): any(.name == key and .valueFrom == null and
          (.value | type == "string" and test(pattern)));
        def covers: any(.name == "COVER_NETWORK_FEES");
        # Unused since rooms opened to everyone. Delete it from the service, then here.
        def oldHosts: any(.name == "ROOM_HOST_HASHES");
        (length == 6 + (if alerts then 1 else 0 end) + (if oldHosts then 1 else 0 end) + (if relay then 1 else 0 end) + (if covers then 5 else 0 end) +
          (if live then 1 else 0 end)) and
        ((relay | not) or pinned("RELAY_KEY")) and
        # Only a server that takes real orders can cover their fees.
        ((covers | not) or (value("COVER_NETWORK_FEES"; "^(true|false)$") and
          (live or value("COVER_NETWORK_FEES"; "^false$")) and
          value("KORA_URL"; "^https://[a-z0-9.-]+$") and value("KORA_WALLET"; "^[1-9A-HJ-NP-Za-km-z]{32,44}$") and
          pinned("KORA_API_KEY") and pinned("KORA_HMAC_SECRET"))) and
        any(.name == "ROOM_STORE" and .value == "firestore") and
        # Real orders are an explicit choice, and need a key of their own.
        (if live then pinned("JUPITER_API_KEY") else any(.name == "LIVE_TRADING" and .value == "false") end) and
        # Room limits need to know who is asking, and only Cloudflare can say.
        pinned("EDGE_KEY") and
        pinned("ROOM_SIGNING_KEY") and pinned("HELIUS_API_KEY") and pinned("BIRDEYE_API_KEY"))
    | .status.traffic
    | select(if $tagUrl == "" then length == 1 else
        length == 2 and any(.tag == "candidate" and .revisionName == $name and
          (.percent // 0) == 0 and .url == $tagUrl) end)
    | .[] | select(.percent == 100 and .tag == null) | .revisionName' ||
    { echo "Unexpected Paper service settings or traffic. Stopping release." >&2; return 1; }
}
verify() {
  local actual
  actual=$(snapshot "${2:-}") || return 1
  [[ "$actual" == "$1" ]]
}

current_main
previous=$(snapshot)
[[ "$previous" =~ ^wyklo-[a-z0-9-]+$ && "$previous" != "$revision" ]]
# The new release must trade, or not, exactly as the service says.
LIVE_TRADING=$(service describe --format=json |
  jq -er '.spec.template.spec.containers[0].env[] | select(.name == "LIVE_TRADING") | .value')
export LIVE_TRADING
gcloud auth configure-docker "$registry" --quiet
docker tag wyklo:release "$tag"
docker push "$tag" | tee "$RUNNER_TEMP/paper-push.log"
digest=$(sed -n 's/.*digest: \(sha256:[a-f0-9]\{64\}\).*/\1/p' "$RUNNER_TEMP/paper-push.log")
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]

promoting=false
recover() {
  local result=$?
  trap - EXIT
  if [[ "$promoting" == true ]]; then
    echo "Promotion failed. Restoring the previous revision." >&2
    service update-traffic --to-revisions="$previous=100" || echo "::error::Traffic restore failed"
  fi
  service update-traffic --remove-tags=candidate || echo "::warning::Check the candidate traffic tag"
  verify "$previous" || { echo "::error::Could not confirm the previous revision is serving"; result=1; }
  exit "$result"
}
trap recover EXIT
# Keep one instance warm so the first visitor after a quiet spell never waits for a start.
service update --image="$image@$digest" --min=1 --no-traffic --tag=candidate --revision-suffix="$suffix"
verify "$previous" "$candidate"
node scripts/smoke-paper.mjs "$SERVICE_URL" "$candidate"
current_main
verify "$previous" "$candidate"
promoting=true
service update-traffic --to-revisions="$revision=100" --remove-tags=candidate
verify "$revision"
node scripts/smoke-paper.mjs "$SERVICE_URL"
trap - EXIT
# The private service that watches closed-browser alerts runs the same image.
if service describe --format=json |
  jq -e 'any(.spec.template.spec.containers[0].env[]; .name == "ALERTS_PUBLIC_KEY")' >/dev/null; then
  name=wyklo-alert-monitor service update --image="$image@$digest"
fi
echo "Verified Paper deployment."
