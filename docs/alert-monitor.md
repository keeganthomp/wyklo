# Alerts when Wyklo is closed

Off unless the server is set up for it. A private Cloud Run service checks everyone's targets once a minute and sends Web Push notifications. It has no trading routes and never submits a transaction.

## Set up

You need the [Firestore service](../infra/gcp/README.md) with `EDGE_KEY` set, running a release that includes `monitor.mjs`. Then run:

```sh
PROJECT=my-project RELEASE_ACCOUNT=releases@my-project.iam.gserviceaccount.com bash scripts/closed-alerts.sh
```

[closed-alerts.sh](../scripts/closed-alerts.sh) creates the notification key, two service accounts, the private service `wyklo-alert-monitor` and the Cloud Scheduler job `wyklo-alert-check`. It waits for a check to pass, then sets `ALERTS_PUBLIC_KEY` on the app, and the next release offers the alerts. Run it again to repair any of it. It keeps the existing key, because a new one would disconnect every browser. Each release moves the private service to the same image as the app.

If you use the [outage emails](../infra/gcp/README.md#outage-and-error-alerts), run `alerts.sh` again too. One of them says when checks stop.

Try it on a real phone before you announce it. Set a target close to the price, close the tab and wait for the notification.

## Turn off

Remove `ALERTS_PUBLIC_KEY` from the app and release, then pause `wyklo-alert-check`. That sets off the outage email once. Browsers can no longer reach their saved alerts, which expire within 30 days.

## How it works

- The app stores each browser's targets and push subscription in the Firestore collection `alertDevices`, under a hash of a random key that only the browser holds. `alertLimits` counts them. [limits.ts](../src/shared/limits.ts) sets how many browsers can join and how long they last without a visit.
- The monitor keeps every browser in memory and reads only the ones that changed. It writes when a target is first seen on the other side or is reached, so quiet minutes cost almost nothing.
- Prices come from the same [Solana pools](../server/market/pools.ts) as the chart. An alert on a sale needs a Jupiter quote for the exact amount. Quotes are limited, so six amounts are checked each minute, starting with the one that has waited longest. If a price is missing the alert stays armed.
- An alert is saved as fired before its notification is sent. A failed send is tried up to three times within five minutes, so a crash can repeat a notification but never lose the history entry. A browser that has unsubscribed is forgotten.
- Notifications are encrypted for the browser. A lock screen can show the market and the price.
- Each check that works leaves a time in `alertLimits/heartbeat`. If it goes stale the app says that checks are running late.

## Test

Start the Firestore emulator and run `FIRESTORE_EMULATOR_HOST=127.0.0.1:8765 node --test tests/alert-*.test.js`. The tests simulate prices, quotes and push services.
