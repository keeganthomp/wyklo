#!/usr/bin/env bash
# Email someone when wyklo.com goes down, starts failing or gets feedback. Run it once, or again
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
  local name=$1 filter=$2 limit=$3 duration=$4 aggregation=$5 advice=$6
  old_policies+=" $(named policies list "$name")"
  jq -n --arg name "$name" --arg filter "$filter" --argjson limit "$limit" --arg duration "$duration" \
    --argjson aggregation "$aggregation" --arg advice "$advice" '{
      displayName: $name,
      combiner: "OR",
      documentation: { content: $advice, mimeType: "text/markdown" },
      alertStrategy: { autoClose: "1800s" },
      conditions: [{
        displayName: $name,
        conditionThreshold: {
          filter: $filter, comparison: "COMPARISON_GT", thresholdValue: $limit,
          duration: $duration, aggregations: [$aggregation]
        }
      }]
    }' | g monitoring policies create --policy-from-file=/dev/stdin \
    ${channels:+--notification-channels="$channels"} >/dev/null
}
total() {
  jq -n --arg period "$1" \
    '{ alignmentPeriod: $period, perSeriesAligner: "ALIGN_SUM", crossSeriesReducer: "REDUCE_SUM" }'
}
service='resource.type = "cloud_run_revision" AND resource.labels.service_name = "wyklo"'
# The app, and the private service that watches closed-browser alerts.
services='resource.type = "cloud_run_revision" AND resource.labels.service_name = one_of("wyklo", "wyklo-alert-monitor")'
logs="https://console.cloud.google.com/run/detail/us-central1/wyklo/logs?project=$PROJECT"

# One failing region is usually that region's network, so wait for a second.
policy 'Wyklo is down' \
  'resource.type = "uptime_url" AND metric.type = "monitoring.googleapis.com/uptime_check/check_passed"' \
  1 60s '{
    "alignmentPeriod": "1200s", "perSeriesAligner": "ALIGN_NEXT_OLDER",
    "crossSeriesReducer": "REDUCE_COUNT_FALSE", "groupByFields": ["resource.label.host"]
  }' "Visitors in at least two regions cannot load the app or its charts. Check [the server]($logs), then Cloudflare."
policy 'Wyklo requests are failing' \
  "$services AND metric.type = \"run.googleapis.com/request_count\" AND metric.labels.response_code_class = \"5xx\"" \
  4 0s "$(total 300s)" "The server failed five or more requests in five minutes. Check [its logs]($logs)."
# A price stream that drops once reconnects by itself. An outage keeps logging.
policy 'Wyklo is logging errors' \
  "$services AND metric.type = \"logging.googleapis.com/log_entry_count\" AND metric.labels.log = \"run.googleapis.com/stderr\"" \
  10 0s "$(total 600s)" "More than ten errors in ten minutes, usually because Helius or Birdeye is failing. Check [the logs]($logs)."
# The server's ordinary log holds one line for each new message and nothing else.
policy 'Wyklo has new feedback' \
  "$service AND metric.type = \"logging.googleapis.com/log_entry_count\" AND metric.labels.log = \"run.googleapis.com/stdout\"" \
  0 0s "$(total 3600s)" "Someone wrote in. Read [the messages](https://console.cloud.google.com/firestore/databases/-default-/data/panel/feedback?project=$PROJECT)."

# Only now drop what this run replaced, so a failed run leaves the old alerts working.
for name in $old_policies; do g monitoring policies delete "$name"; done
for name in $old_checks; do g monitoring uptime delete "$name"; done
if [[ -n "$channels" ]]; then echo "Alerts are on."; else echo "Alerts are on, but nobody gets them. Set ALERT_EMAIL."; fi
