#!/usr/bin/env bash
# Update one pre-provisioned Paper service. Public access and IAM stay outside CD.
set -euo pipefail
: "${PROJECT:?}" "${SERVICE_URL:?}" "${GH_TOKEN:?}" "${WYKLO_ID_TOKEN:?}" "${WYKLO_SMOKE_HOST:?}"
region=us-central1
registry="$region-docker.pkg.dev"
image="$registry/$PROJECT/releases/wyklo"
tag="$image:$GITHUB_SHA-$GITHUB_RUN_ATTEMPT"
suffix="g$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
revision="wyklo-$suffix"

current_main() {
  local latest
  latest=$(gh api "repos/$GITHUB_REPOSITORY/branches/main" --jq .commit.sha)
  [[ "$latest" == "$GITHUB_SHA" ]] || { echo "main has moved. Stopping release." >&2; return 1; }
}
service() {
  local action=$1
  shift
  gcloud run services "$action" wyklo --project="$PROJECT" --region="$region" --quiet "$@"
}
snapshot() {
  service describe --format=json | jq -ce --arg url "$SERVICE_URL" '
    select(.status.url == $url and .metadata.annotations["run.googleapis.com/maxScale"] == "2")
    | select(.spec.template.spec.containers | length == 1)
    | select(.spec.template.spec.containers[0].env |
        any(.name == "ROOM_SIGNING_KEY" and .valueFrom.secretKeyRef.name != null) and
        any(.name == "ROOM_HOST_HASHES" and (.value | length) > 0))
    | select(.spec.template.spec.containers[0].env | from_entries |
        .ROOM_STORE == "firestore" and .LIVE_TRADING == "false")
    | .status.traffic'
}
serving() {
  jq -er '[.[] | select(.percent == 100)] | select(length == 1) | .[0].revisionName'
}
verify() {
  local actual
  actual=$(snapshot | serving) || return 1
  [[ "$actual" == "$1" ]]
}

current_main
previous=$(snapshot | serving)
[[ "$previous" =~ ^wyklo-[a-z0-9-]+$ && "$previous" != "$revision" ]]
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
  verify "$previous" || echo "::error::Could not confirm the previous revision is serving"
  exit "$result"
}
trap recover EXIT
service update --image="$image@$digest" --no-traffic --tag=candidate --revision-suffix="$suffix"
traffic=$(snapshot)
[[ "$(serving <<< "$traffic")" == "$previous" ]]
candidate=$(jq -er --arg name "$revision" '.[] | select(.tag == "candidate" and .revisionName == $name) | .url' <<< "$traffic")
node scripts/smoke-paper.mjs "$SERVICE_URL" "$candidate"
current_main
verify "$previous"
promoting=true
service update-traffic --to-revisions="$revision=100" --remove-tags=candidate
verify "$revision"
node scripts/smoke-paper.mjs "$SERVICE_URL"
trap - EXIT
echo "Verified Paper deployment."
