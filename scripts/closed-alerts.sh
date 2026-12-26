#!/usr/bin/env bash
# Set up the private service that watches alerts for people whose browser is closed. Run it once,
# after a release that includes it, or again to repair it:
# PROJECT=my-project RELEASE_ACCOUNT=releases@my-project.iam.gserviceaccount.com bash scripts/closed-alerts.sh
# It needs Node, jq and `npm ci`. People can turn the alerts on after the next release.
set -euo pipefail
: "${PROJECT:?Set PROJECT to the Google Cloud project ID}"
: "${RELEASE_ACCOUNT:?Set RELEASE_ACCOUNT to the service account that releases Wyklo}"
cd "$(dirname "$0")/.."
region=us-central1
monitor=wyklo-alert-monitor
g() { gcloud "$@" --project="$PROJECT" --quiet; }
quiet() { g "$@" >/dev/null; }

g services enable cloudscheduler.googleapis.com
app=$(g run services describe wyklo --region="$region" --format=json)
container() { jq -er ".spec.template.spec.containers[0] | $1" <<<"$app"; }
image=$(container .image)
helius=$(container '.env[] | select(.name == "HELIUS_API_KEY").valueFrom.secretKeyRef | .name + ":" + .key')

# Releases update this service with the same role they have on the app.
release_role=$(g run services get-iam-policy wyklo --region="$region" --format=json |
  jq -er --arg member "serviceAccount:$RELEASE_ACCOUNT" '[.bindings[] |
    select(.role != "roles/run.invoker" and (.members | index($member))) | .role] | first') ||
  { echo "$RELEASE_ACCOUNT does not release wyklo." >&2; exit 1; }

# One account reads alerts, the other may only start a check.
account() {
  local email="$1@$PROJECT.iam.gserviceaccount.com"
  g iam service-accounts describe "$email" >/dev/null 2>&1 ||
    quiet iam service-accounts create "$1" --display-name="$2" || return 1
  # A new account takes a moment to be usable.
  until g iam service-accounts describe "$email" >/dev/null 2>&1; do sleep 2; done
  echo "$email"
}
runtime=$(account wyklo-alerts 'Wyklo closed-browser alerts')
caller=$(account wyklo-alerts-timer 'Starts Wyklo alert checks')

# The private key is only ever kept in Secret Manager. A new key would disconnect every browser, so
# keep the one that is there.
if ! g secrets describe alerts-vapid >/dev/null 2>&1; then
  quiet secrets create alerts-vapid --replication-policy=automatic
fi
if [[ -z $(g secrets versions list alerts-vapid --filter='state = ENABLED' --format='value(name)') ]]; then
  private=$(node --input-type=module -e "
    import { generateVAPIDKeys } from 'web-push'
    process.stdout.write(generateVAPIDKeys().privateKey)")
  printf %s "$private" | quiet secrets versions add alerts-vapid --data-file=-
fi
version=$(g secrets versions list alerts-vapid --filter='state = ENABLED' --sort-by=~createTime --limit=1 \
  --format='value(name.basename())')
public=$(g secrets versions access "$version" --secret=alerts-vapid | node --input-type=module -e "
  import { createECDH } from 'node:crypto'
  import { readFileSync } from 'node:fs'
  const pair = createECDH('prime256v1')
  pair.setPrivateKey(readFileSync(0, 'utf8'), 'base64url')
  process.stdout.write(pair.getPublicKey('base64url'))")
[[ "$public" =~ ^B[A-Za-z0-9_-]{86}$ ]] || { echo "Could not read the notification key." >&2; exit 1; }

for secret in alerts-vapid "${helius%:*}"; do
  quiet secrets add-iam-policy-binding "$secret" --member="serviceAccount:$runtime" \
    --role=roles/secretmanager.secretAccessor
done
database="projects/$PROJECT/databases/(default)"
quiet projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$runtime" \
  --role=roles/datastore.user \
  --condition="title=wyklo-alerts,expression=resource.name == \"$database\""

# Old browsers delete themselves. Nothing searches the rest, so don't pay to index it.
for group in alertDevices alertLimits; do
  quiet firestore fields ttls update expiresAt --collection-group="$group" --enable-ttl --async
done
for field in rules events ready pending subscription; do
  quiet firestore indexes fields update "$field" --collection-group=alertDevices --disable-indexes --async
done
quiet firestore indexes fields update members --collection-group=alertLimits --disable-indexes --async

# One small check at a time, with nothing running in between.
g run deploy "$monitor" --region="$region" --image="$image" --command=node --args=monitor.mjs \
  --service-account="$runtime" --ingress=internal --no-allow-unauthenticated \
  --min=0 --max=1 --concurrency=1 --cpu=0.5 --memory=512Mi --timeout=60s \
  --set-env-vars="ALERT_MONITOR=true,LIVE_TRADING=false,VAPID_PUBLIC_KEY=$public,VAPID_SUBJECT=https://wyklo.com" \
  --set-secrets="VAPID_PRIVATE_KEY=alerts-vapid:$version,HELIUS_API_KEY=$helius"
quiet run services add-iam-policy-binding "$monitor" --region="$region" \
  --member="serviceAccount:$caller" --role=roles/run.invoker
quiet run services add-iam-policy-binding "$monitor" --region="$region" \
  --member="serviceAccount:$RELEASE_ACCOUNT" --role="$release_role"
quiet iam service-accounts add-iam-policy-binding "$runtime" \
  --member="serviceAccount:$RELEASE_ACCOUNT" --role=roles/iam.serviceAccountUser

origin=$(g run services describe "$monitor" --region="$region" --format='value(status.url)')
action=create
if g scheduler jobs describe wyklo-alert-check --location="$region" >/dev/null 2>&1; then action=update; fi
quiet scheduler jobs "$action" http wyklo-alert-check --location="$region" --schedule='* * * * *' \
  --uri="$origin/tick" --http-method=POST --attempt-deadline=60s --max-retry-attempts=0 \
  --oidc-service-account-email="$caller" --oidc-token-audience="$origin"

# Offer alerts only once a check has really run.
echo "Waiting for the first check."
started=$(date -u +%Y-%m-%dT%H:%M:%SZ)
for _ in {1..30}; do
  sleep 10
  passed=$(g logging read "resource.labels.service_name=\"$monitor\" AND httpRequest.status=204 AND timestamp>=\"$started\"" \
    --limit=1 --format='value(timestamp)')
  if [[ -n "$passed" ]]; then
    quiet run services update wyklo --region="$region" --no-traffic --update-env-vars="ALERTS_PUBLIC_KEY=$public"
    echo "Checks are running. The next release offers the alerts."
    exit 0
  fi
done
echo "No check ran in five minutes. Look at the logs of $monitor. Nothing is offered to visitors yet." >&2
exit 1
