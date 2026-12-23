# Private background alerts for Paper

Background alerts are opt-in. The standard Paper deployment leaves them off. Limit enrollment to testers. The pilot supports twelve browsers with outstanding targets. Removing the last rule or syncing the last hit releases the slot. For a pilot, use an isolated Firestore Paper environment and a second, private Cloud Run service. The private service samples prices, records crossings and sends Web Push notifications. It has no trading routes and never submits a transaction.

## Prepare the pilot

1. Set up the Firestore Paper environment in `infra/gcp/README.md`. Use separate service identities and a reviewed image digest built with `npm run build:cloud`. The image needs both `start.mjs` and `monitor.mjs` in `/app`.
2. Enable Cloud Scheduler and Secret Manager. Deny direct client access to Firestore. [Enable TTL](https://docs.cloud.google.com/firestore/native/docs/ttl) on the timestamp `expiresAt` in both `alertDevices` and `alertLimits`. Keep the ascending single-field index on `alertDevices.nextCheck`. Exempt unused fields, especially subscriptions, rules and events, from indexing. A browser registration expires after at most seven days without renewal. The app enforces expiry independently of TTL cleanup.
3. Generate one VAPID key pair with the installed `web-push` package in a secure environment. Keep the private key out of shell history, logs and source control. Store it and a dedicated HTTPS Solana mainnet RPC URL supporting `getSlot` as separate secrets named `alerts-vapid` and `alerts-rpc`. Pin numeric versions using [Cloud Run secret bindings](https://docs.cloud.google.com/run/docs/configuring/services/secrets). Use a monitored contact URI such as a `mailto` address for `VAPID_SUBJECT`. A VAPID key change may require browsers to resubscribe.
4. Give the monitor runtime identity database-scoped `roles/datastore.user` and `roles/secretmanager.secretAccessor` on those two secrets only. The separate Scheduler caller needs only Cloud Run Invoker on the private monitor. Use managed identities. The deployer needs permission to act as the relevant service accounts. Keep the Cloud Scheduler service agent role intact.

## Schedule the private service

Set `PROJECT`, `REGION`, `IMAGE_DIGEST` (full registry reference), `MONITOR_ACCOUNT` and `SCHEDULER_ACCOUNT` (service account emails), `VAPID_PUBLIC_KEY`, `VAPID_SUBJECT`, `VAPID_VERSION` and `RPC_VERSION`. Use the [default service URL in the same project](https://docs.cloud.google.com/run/docs/securing/ingress) so Scheduler can reach internal ingress.

```sh
gcloud run deploy wyklo-alert-monitor \
  --project="$PROJECT" --region="$REGION" --image="$IMAGE_DIGEST" \
  --command=node --args=monitor.mjs --service-account="$MONITOR_ACCOUNT" \
  --ingress=internal --no-allow-unauthenticated --invoker-iam-check \
  --min=0 --max=1 --concurrency=1 --timeout=60s \
  --set-env-vars="ALERT_MONITOR=true,LIVE_TRADING=false,VAPID_PUBLIC_KEY=$VAPID_PUBLIC_KEY,VAPID_SUBJECT=$VAPID_SUBJECT" \
  --set-secrets="VAPID_PRIVATE_KEY=alerts-vapid:$VAPID_VERSION,SOLANA_RPC_URL=alerts-rpc:$RPC_VERSION"

gcloud run services add-iam-policy-binding wyklo-alert-monitor \
  --project="$PROJECT" --region="$REGION" --role=roles/run.invoker \
  --member="serviceAccount:$SCHEDULER_ACCOUNT"

ORIGIN=$(gcloud run services describe wyklo-alert-monitor \
  --project="$PROJECT" --region="$REGION" --format='value(status.url)')

gcloud scheduler jobs create http wyklo-alert-check \
  --project="$PROJECT" --location="$REGION" --schedule='* * * * *' \
  --uri="$ORIGIN/tick" --http-method=POST --attempt-deadline=60s --max-retry-attempts=0 \
  --oidc-service-account-email="$SCHEDULER_ACCOUNT" --oidc-token-audience="$ORIGIN"
```

The [OIDC audience](https://docs.cloud.google.com/run/docs/triggering/using-scheduler) is the service origin without the path. Only an empty `POST /tick` starts a check. Cloud Run enforces authentication before the container sees the request. Never grant public invocation or expose this service through the app's public ingress.

## Verify and operate

- Use a disposable local emulator and Node 24 for `FIRESTORE_EMULATOR_HOST=127.0.0.1:8765 node --test tests/alert-monitor.test.js`. The tests simulate market, RPC and push responses. The replica test uses real Firestore transactions against loopback.
- In staging, check effective IAM policies for broad grants, confirm unauthenticated calls fail, then confirm Scheduler receives HTTP 204. On the separate pilot Paper app set only `ALERTS_PUBLIC_KEY` to the same public key in addition to its normal Firestore settings. Keep the private key, RPC URL and monitor flag off the app. With an opted-in test browser on HTTPS, set a test alert, close the tab, verify the notification and history after a crossing, then turn monitoring off. Test revocation before inviting users.
- A run reads up to 12 due registrations, oldest first. Each registration allows 25 rules and three distinct sale sizes. A run handles up to three groups of three distinct sizes, sharing quotes across matching rules. It spaces keyless Jupiter requests by at least 2.1 seconds per process. At full capacity with distinct sizes, a device may wait several minutes between checks. Brief crossings can be missed. Watch aggregate counts for unavailable prices, deferred devices, pending sends and failed deliveries. Monitor request failures, database usage, provider limits and cost before raising capacity.
- The monitor compares [Jupiter price blocks](https://developers.jup.ag/docs/price) with the Solana RPC head and rejects future blocks and prices over 24 slots behind. Dollar references expire 15 seconds after request. A sale requires a matching unexpired anonymous quote for the exact input quantity, before network costs. Missing data leaves the rule armed. No chart-price fallback is used.
- Firestore records the event before dispatch. A single hit sends the rule ID, ticker, alert type and observation time in an encrypted message. Multiple hits in one scan share a notification containing a random group ID, count and earliest observation time. Each hit remains a separate history entry. The browser may show the ticker and alert type on the lock screen. A successful send means the push service accepted the message. Delivery to the device can still fail. Temporary failures can retry for up to three attempts within five minutes. Retries reuse the same event ID and notification topic. An interrupted acknowledgement can still result in duplicate delivery. HTTP 404 or 410 retires the registration. A notification already in flight may still arrive after opt-out.
- Pause the Scheduler job to stop new checks. Allow in-flight requests to drain. Clients can remove registrations while the pilot API remains enabled. Disable new enrollment by removing `ALERTS_PUBLIC_KEY` from the pilot app, then verify the monitor stays private and any remaining registrations expire.
