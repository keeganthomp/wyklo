#!/usr/bin/env bash
# Email someone when wyklo.com goes down, starts failing, gets feedback or runs low on money for fees. Run it once, or again
# after changing a rule here: PROJECT=my-project ALERT_EMAIL=me@example.com bash scripts/alerts.sh
# Leave ALERT_EMAIL out to keep whoever already gets them.
set -euo pipefail
: "${PROJECT:?Set PROJECT to the Google Cloud project ID}"
g() { gcloud "$@" --project="$PROJECT" --quiet; }
# What an earlier run made under this name. Alerts made by hand have other names and stay.
named() { g monitoring "$1" "$2" --filter="displayName = \"$3\"" --format='value(name)'; }
# gcloud manages contacts only through its beta commands, so call the API instead.
contacts() {
  curl -fsS --max-time 15 --config <(printf 'header = "Authorization: Bearer %s"' "$(gcloud auth print-access-token)") \
    -H "x-goog-user-project: $PROJECT" -H 'content-type: application/json' "$@" \
    "https://monitoring.googleapis.com/v3/projects/$PROJECT/notificationChannels"
}

old_checks=''
old_policies=''
saved=$(contacts | jq -c '[.notificationChannels[]? | select(.displayName == "Wyklo alerts")]')
if [[ -n "${ALERT_EMAIL:-}" ]] && ! jq -e 'any(.[]; .labels.email_address == env.ALERT_EMAIL)' <<<"$saved" >/dev/null; then
  created=$(jq -n '{ type: "email", displayName: "Wyklo alerts", labels: { email_address: env.ALERT_EMAIL } }' |
    contacts --data @-)
  saved=$(jq -c --argjson new "$created" '. + [$new]' <<<"$saved")
fi
channels=$(jq -r 'map(.name) | join(",")' <<<"$saved")

# Ask the way a visitor does, through Cloudflare. The run.app address refuses strangers
# once EDGE_KEY is set, and the API answers only our own pages.
check() {
  local name=$1 host=$2 path=$3
  shift 3
  old_checks+=" $(named uptime list-configs "$name")"
  g monitoring uptime create "$name" --resource-type=uptime-url \
    --resource-labels="host=$host,project_id=$PROJECT" --protocol=https --path="$path" \
    --validate-ssl=true --period=1 --timeout=10 "$@" >/dev/null
}
check 'Wyklo app' wyklo.com /app
check 'Wyklo charts' api.wyklo.com /api/candles/SOL/1D --headers=Origin=https://wyklo.com

# Send one email when something starts and one when it ends, however much arrives between.
policy() {
  local name=$1 condition=$2 advice=$3
  old_policies+=" $(named policies list "$name")"
  jq -n --arg name "$name" --argjson condition "$condition" --arg advice "$advice" '{
      displayName: $name,
      combiner: "OR",
      documentation: { content: $advice, mimeType: "text/markdown" },
      # Google requires a limit on rules that match a log line, and refuses one on the rest.
      alertStrategy: ({ autoClose: "1800s" } +
        if $condition.conditionMatchedLog then { notificationRateLimit: { period: "3600s" } } else {} end),
      conditions: [{ displayName: $name } + $condition]
    }' | g monitoring policies create --policy-from-file=/dev/stdin \
    ${channels:+--notification-channels="$channels"} >/dev/null
}
above() {
  jq -n --arg filter "$1" --argjson limit "$2" --arg duration "$3" --argjson aggregation "$4" '{
    conditionThreshold: {
      filter: $filter, comparison: "COMPARISON_GT", thresholdValue: $limit,
      duration: $duration, aggregations: [$aggregation]
    }
  }'
}
missing() {
  jq -n --arg filter "$1" --arg duration "$2" --argjson aggregation "$3" \
    '{ conditionAbsent: { filter: $filter, duration: $duration, aggregations: [$aggregation] } }'
}
total() {
  jq -n --arg period "$1" \
    '{ alignmentPeriod: $period, perSeriesAligner: "ALIGN_SUM", crossSeriesReducer: "REDUCE_SUM" }'
}
of() { echo "resource.type = \"cloud_run_revision\" AND resource.labels.service_name = \"$1\""; }
logs() { echo "https://console.cloud.google.com/run/detail/us-central1/$1/logs?project=$PROJECT"; }

# One failing region is usually that region's network, so wait for a second.
policy 'Wyklo is down' "$(above \
  'resource.type = "uptime_url" AND metric.type = "monitoring.googleapis.com/uptime_check/check_passed"' \
  1 60s '{
    "alignmentPeriod": "1200s", "perSeriesAligner": "ALIGN_NEXT_OLDER",
    "crossSeriesReducer": "REDUCE_COUNT_FALSE", "groupByFields": ["resource.label.host"]
  }')" "Visitors in at least two regions cannot load the app or its charts. Check [the server]($(logs wyklo)), then Cloudflare."
policy 'Wyklo requests are failing' "$(above \
  "$(of wyklo) AND metric.type = \"run.googleapis.com/request_count\" AND metric.labels.response_code_class = \"5xx\"" \
  4 0s "$(total 300s)")" "The server failed five or more requests in five minutes. Check [its logs]($(logs wyklo))."
# A price stream that drops once reconnects by itself. An outage keeps logging.
policy 'Wyklo is logging errors' "$(above \
  "$(of wyklo) AND metric.type = \"logging.googleapis.com/log_entry_count\" AND metric.labels.log = \"run.googleapis.com/stderr\"" \
  10 0s "$(total 600s)")" "More than ten errors in ten minutes, usually because Helius or Birdeye is failing. Check [the logs]($(logs wyklo))."
# The server logs this line for each new message. Other lines share the same log.
policy 'Wyklo has new feedback' "$(jq -n --arg filter "$(of wyklo) AND textPayload = \"New feedback.\"" \
  '{ conditionMatchedLog: { filter: $filter } }')" "Someone wrote in. Read [the messages](https://console.cloud.google.com/firestore/databases/-default-/data/panel/feedback?project=$PROJECT)."
# The server logs this line once a day while the balance is low.
policy 'Wyklo fee wallet is low' "$(jq -n --arg filter "$(of wyklo) AND textPayload = \"The fee wallet is low.\"" \
  '{ conditionMatchedLog: { filter: $filter } }')" "Under 0.05 SOL is left to pay people's network fees. Send SOL to the address in KORA_WALLET, under [the server's settings](https://console.cloud.google.com/run/detail/us-central1/wyklo/revisions?project=$PROJECT). Below 0.01, their own wallets pay again."
# A check runs every minute. Watching for the good ones catches a stopped schedule as well as errors.
policy 'Wyklo alerts are not being checked' "$(missing \
  "$(of wyklo-alert-monitor) AND metric.type = \"run.googleapis.com/request_count\" AND metric.labels.response_code_class = \"2xx\"" \
  600s "$(total 60s)")" "No check of closed-browser alerts has passed for ten minutes, so people are missing them. Check [the logs]($(logs wyklo-alert-monitor)), then the Cloud Scheduler job wyklo-alert-check."

# Only now drop what this run replaced, so a failed run leaves the old alerts working.
for name in $old_policies; do g monitoring policies delete "$name"; done
for name in $old_checks; do g monitoring uptime delete "$name"; done
if [[ -n "$channels" ]]; then echo "Alerts are on."; else echo "Alerts are on, but nobody gets them. Set ALERT_EMAIL."; fi
