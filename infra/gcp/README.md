# Wyklo on Google Cloud

Deploy one region per environment, with a dedicated project and database. Start privately in Paper. Choose one path per service. The Firestore release workflow and the Cloud SQL Terraform stack must never manage the same service. Neither migrates existing D1 data.

## Paper with Firestore and chart rooms

Use this path for shared charts without a continuously running SQL instance. The server streams prices and shares cached candles, also between instances and releases. Stage privately and verify access before opening the charts. The runtime has no order database and rejects Live configuration.

1. Create a project budget with actual and forecast alerts. Enable Cloud Run, Artifact Registry, Firestore, IAM, IAM Credentials and STS. Create a regional Docker repository named `releases` in `us-central1`. Apply `paper-cleanup.json` to that dedicated repository to retain the latest three images and expire older builds after seven days.
2. Create a Standard Native mode `(default)` Firestore database in the same region. Enable deletion protection. Keep mobile and web client access denied. Disable unused single-field indexes and enable TTL on the timestamp `expiresAt` for **each** of `rooms`, `roomBoards`, `roomPeers` and `charts`. Parent deletes do not cascade. The app enforces the 24-hour deadline even when TTL is delayed. `charts` holds the last candles of each chart, one document per market and interval, and is safe to delete at any time. End room removes the room, seats and board in one batch.
3. Enable Secret Manager. Generate a 32-byte cryptographically random server signing key encoded as unpadded base64url (43 characters). Store the Helius and Birdeye keys as separate secrets. On an existing service, [market-secrets.sh](../../scripts/market-secrets.sh) stores, checks and binds both. Bind `ROOM_SIGNING_KEY`, `HELIUS_API_KEY` and `BIRDEYE_API_KEY` to pinned Secret Manager versions. The runtime needs Secret Accessor on those three secrets only. Rotating the signing key invalidates all links and seats.
4. Give a dedicated runtime account `roles/datastore.user` restricted to this database. Build the Dockerfile for Linux amd64, push a reviewed image to the `wyklo` package and deploy by digest to the `wyklo` service. Use the runtime account, managed credentials, request-based CPU, 1 vCPU, 512 MiB, port 8080, concurrency 1,000, 3,600-second request timeout, one minimum and two maximum instances at service level. Set `ROOM_STORE=firestore` and `LIVE_TRADING=false` alongside the signing key. Rooms open once `EDGE_KEY` is set, as described under [Cloudflare in front](#cloudflare-in-front). Keep the Invoker IAM check enabled.
5. Set `WYKLO_ID_TOKEN` privately to a short-lived identity token and `WYKLO_EDGE_KEY` to the service's `EDGE_KEY`. Run `node scripts/smoke-paper.mjs "$SERVICE_URL"` from the repo root. Use the exact HTTPS origin from `status.url`. The check covers both HTML pages, scripts, unsigned and tampered requests, the Paper guard, permissions, persistence, chat and room cleanup. Clear credentials afterwards.
6. Verify the fallback revision has the same protections. Remove all test traffic tags. For public charts, grant Cloud Run Invoker to `allUsers` on this service only and repeat the smoke test without an identity token. Revoke public invocation if the check fails. Never route public traffic or a public tag to an earlier build without the room checks.

### Paper traffic limits

[limits.ts](../../src/shared/limits.ts) holds every limit on rooms and traffic, with a note on each. Change one there and nowhere else.

With `EDGE_KEY` set, the app takes the visitor's address from Cloudflare and counts each network's pages, downloads, candles, price streams, room requests, new rooms and room costs. Charts and older candles that need a new read from Birdeye have a smaller share, and copies the server already holds don't count towards it. An IPv6 network is a /56, the most one home usually gets. Addresses stay in memory. Without the key the app ignores address headers and refuses new rooms. Each process limits room and static requests separately before reading bodies. Two instances hold about 1,800 price streams, one for each viewer. Past that, a browser asks for current prices every few seconds instead of keeping a stream. Static GET responses share a budget measured after compression. Health checks stay independent. These limits are shared across visitors to one instance, so heavy traffic can affect other users.

`roomSpending` caps what rooms can cost in Firestore. It is $3 a day for each instance, so two instances spend at most about $6 a day once running. A fresh instance starts with a full day's money. Each network gets a twentieth of that. When it runs out, rooms slow down until the allowance refills, and the server logs an error that the [alerts](#outage-and-error-alerts) pick up. Charts and prices carry on. The count is in memory and only covers Firestore. Cloud Run and network costs are extra.

The server checks credentials and throttles requests before opening Firestore. Firestore also enforces each person's quotas across replicas. Invites expire with the room. Clients receiving HTTP 429 should wait for `Retry-After` before retrying.

Public traffic reaches Cloud Run before these limits apply. For per-IP filtering at the edge, put the service behind an external Application Load Balancer with Cloud Armor and restrict direct ingress. Plan a trusted hostname and a private way to smoke-test candidate revisions before changing ingress. The direct release workflow expects public ingress and tagged Cloud Run URLs. The Cloud SQL stack below manages its own service.

Unchanged sync reads one header and up to twelve seat documents, skipping the board. Everyone polling a room within 75 ms shares one read, so a busy room costs about the same however many people are in it. An open price stream keeps an instance active and billed until the last viewer leaves. That is about $0.09 an hour per instance at [list price](https://cloud.google.com/run/pricing) after the free tier. Streams end every two to five minutes and browsers reconnect at once, so a replaced revision stops soon after a release. Active cursor relays, retries, larger rooms and additional clients increase costs. Check actual usage, denied requests, CPU, database operations, image storage and egress. The instance target can be exceeded briefly. A budget sends alerts and cannot stop charges.

### Production hostnames

`wyklo.com` serves the pages and `api.wyklo.com` serves `/api/*`. Both are Cloud Run domain mappings to the `wyklo` service, with DNS in the `wyklo-com` Cloud DNS zone. [hosts.ts](../../src/shared/hosts.ts) is the only place that names them. The API host accepts browser requests from `https://wyklo.com` only and serves no pages. The `run.app` address still serves both from one origin. Keep `GCP_SERVICE_URL` set to it, because the release checks use it. Canonical links, previews and the sitemap always name `wyklo.com`. Domain mappings are in preview. Move both names to the load balancer before Live.

### Cloudflare in front

Cloudflare's free plan caches scripts and fonts near visitors and limits each address before traffic reaches Cloud Run. The Cloud Run domain mappings stay underneath. Do the steps in this order. The site keeps working at every point.

1. Add `wyklo.com` to Cloudflare on the Free plan. Compare the imported DNS records with the `wyklo-com` Cloud DNS zone and add any that are missing. Set every record to **DNS only**. If the domain has DNSSEC on, turn it off at the registrar and wait for the old DS record to expire. Then point the registrar's nameservers at Cloudflare and wait until the zone is active.
2. Set SSL/TLS to **Full (strict)** and the minimum TLS version to 1.2. Keep **Always Use HTTPS** off, so Google can still renew its certificate over HTTP. Google already redirects visitors to HTTPS. Keep **Bot Fight Mode** off, so it cannot challenge search engines and AI agents. In the AI crawler policies allow Search, Agents and Training, so the site stays readable to search engines and AI agents.
3. Add one rate limiting rule: block an address for 10 seconds after 200 requests in 10 seconds. Match `http.request.uri.path ne "/api/room"`, plus `and not ends_with(http.request.uri.path, ".js")` and the same for `.css`, `.woff2`, `.png`, `.jpg` and `.svg`. Rooms send cursor updates faster than that and have their own limits. One app load fetches about 20 static files, so counting them would block people who share an address. Then set the caching level to **Ignore query string**, because no page or file depends on one.
4. Generate a 32-byte random value encoded as unpadded base64url (43 characters). Add a request header transform rule for all requests that **sets** `x-wyklo-edge` to it.
5. Wait until the edge certificate under SSL/TLS is **Active**. Switch `wyklo.com` and `api.wyklo.com` to **Proxied**. Check the pages, live prices, a chart and a room. For `www`, add a proxied record and a redirect rule to `https://wyklo.com`.
6. Turn on Web Analytics for `wyklo.com` with automatic setup. It counts page views and visits without cookies.
7. Wait at least 48 hours after the nameserver change, because some networks still send visitors straight to Google until then. Then store the same value in the `production` GitHub environment as `WYKLO_EDGE_KEY` and in Secret Manager. Give the runtime account Secret Accessor on it and bind a pinned version to the service as `EDGE_KEY`. From then on Wyklo refuses requests that skip Cloudflare, including the `run.app` address, and visitors can start rooms. Releases need the key in both places. Do this last. Every visitor gets HTTP 403 if the header is missing.

To undo it, remove `EDGE_KEY` from the service first, then set the records back to **DNS only**. Without the key nobody can start a room, though open rooms carry on, and releases stop before deploying until it is back. The mapped certificates last 90 days. Check in the month before they expire that Google has renewed them. If not, set the records to **DNS only** until it has, with `EDGE_KEY` removed.

### Relay for chart rooms

Cursors travel between browsers through Cloudflare's TURN relay, which hides people's addresses from each other. Without a relay key rooms still work, but the server carries every cursor, which is slower and costs more Firestore use.

1. In Cloudflare, open **Realtime** and create a TURN key. Note its ID and secret.
2. Create an API token with only **Account Analytics: Read** on this account. The server uses it to stop before the free 1,000 GB a month runs out. `roomRelay` in [limits.ts](../../src/shared/limits.ts) sets where.
3. Store `{"account":"…","id":"…","secret":"…","usage":"…"}` in Secret Manager, with the account ID, key ID, key secret and API token. Give the runtime account Secret Accessor on it and bind a pinned version as `RELAY_KEY`. Bind it only once the release that knows this setting is live, because earlier release scripts refuse unknown settings.

If a usage check fails, the server gives no new passes until one succeeds, and logs an error. To turn the relay off, remove `RELAY_KEY`.

### Outage and error alerts

[alerts.sh](../../scripts/alerts.sh) emails one address when the site needs attention. It needs `jq` and an account that can edit Cloud Monitoring. Run it by hand, and again after changing a rule. It replaces only the checks and rules it makes itself, by name.

- **Down:** the app or a chart's candles fail from two regions. Google asks every minute from six places, through Cloudflare, so the checks keep working once `EDGE_KEY` is set.
- **Failing requests:** five or more 5xx responses in five minutes.
- **Logged errors:** more than ten in ten minutes, which usually means Helius or Birdeye is failing.
- **Closed-browser alerts:** no check has passed for ten minutes, whether checks are failing or not running. It stays quiet if they were never set up.
- **New feedback:** someone wrote in from the app. A busy hour still sends one email.
- **Fee wallet:** under 0.05 SOL is left to [cover network fees](#real-orders). It repeats about once a day until someone tops it up.

The checks stay within the free million runs a month. Google plans to charge for alert rules [no sooner than September 2027](https://cloud.google.com/products/observability/pricing). Errors that only happen in a visitor's browser are not covered. The checks run on Google Cloud too, so a wide Google outage could delay an alert.

### Feedback

Messages sent from the app land in the Firestore collection `feedback`, each with its text and time. Read and delete them in the [console](https://console.cloud.google.com/firestore). They never appear in the logs. `feedback` in [limits.ts](../../src/shared/limits.ts) sets how many one network and one server accept. Like rooms, feedback needs `EDGE_KEY`, and the app hides the form without it. The same words are kept once. These limits bound a flood from many networks at once, but it can use up the shared allowance until that refills.

### Real orders

[Live trading](../../docs/live-trading.md) is off unless the service says otherwise. To switch it on:

1. Enable TTL on `expiresAt` for the Firestore collection `orders`. Claims are kept for seven days.
2. Create a Jupiter API key and store it in Secret Manager. Give the runtime account access to that secret only.
3. Update the service with `LIVE_TRADING=true` and `JUPITER_API_KEY` pinned to a numeric version, in one step. The server refuses to start with one and not the other, or without `EDGE_KEY`.
4. In Cloudflare, turn on **IP Geolocation** under Network. It adds the `CF-IPCountry` header, and without it stocks stay on paper.
5. The terms, privacy and risk pages in [legal.ts](../../scripts/legal.ts) describe wyklo.com with live trading on. Change them for a service that keeps it off.

Later releases keep the setting and check it. To switch it off, set `LIVE_TRADING=false` and remove the key in one step. Orders already sent still land.

To pay the network fee for those orders, [run Kora on mainnet](../kora/README.md#deploy-it-to-mainnet), wait until a release that knows these settings is live, then add all five in one step: `COVER_NETWORK_FEES=true`, `KORA_URL`, `KORA_WALLET`, and `KORA_API_KEY` and `KORA_HMAC_SECRET` pinned to numeric versions of Kora's secrets. To switch it off, set `COVER_NETWORK_FEES=false`. People's wallets then pay as before.

### Keyless delivery

Use a separate release service account. Grant Artifact Registry Writer on the release repository, Service Account User on the runtime account, and Cloud Run Invoker on this service. Grant a custom role on this service with `run.services.get`, `run.services.update`, `run.revisions.get`, `run.revisions.list` and `run.operations.get`. The release account needs no project administration, direct database grants or IAM policy writes.

Create a dedicated Workload Identity pool using the GitHub Actions OIDC issuer. Map the subject and numeric repository ID. Require the exact numeric repository and owner IDs, event `push`, ref `refs/heads/main`, environment `production` and the repository's exact `.github/workflows/check.yml@refs/heads/main` workflow ref. Grant Workload Identity User on the release account only to the matching repository ID in this pool.

Restrict the GitHub `production` environment to the `main` branch. Store `GCP_PROJECT`, `GCP_RELEASE_ACCOUNT`, `GCP_WORKLOAD_PROVIDER` (full resource name), `GCP_SERVICE_URL` and `WYKLO_EDGE_KEY` in its secrets. Set the repository variable `WYKLO_PAPER_CD` to `enabled` only after testing the initial private revision. Forks and pull requests skip release. CI runs the Firestore emulator on loopback with a disposable project. To reproduce locally, start that emulator and set `FIRESTORE_EMULATOR_HOST=127.0.0.1:8765` for `npm run check`.

After both checks pass, CD builds before cloud authentication. The release script checks service limits, ingress, Invoker IAM enforcement, the six standard environment variables, including `EDGE_KEY`, plus the optional `RELAY_KEY`, the `JUPITER_API_KEY` that [real orders](#real-orders) need, the five settings that cover their fees and the public key for [closed-browser alerts](../../docs/alert-monitor.md), the pinned secret versions and traffic tags. If settings have drifted, inspect the service before retrying. Only the current candidate may have a tag during staging.

Each release keeps one instance warm at service level, about $10/month at [list price](https://cloud.google.com/run/pricing) with request-based CPU. To scale to zero again, change `--min` in the release script.

CD stages a digest with zero traffic, tests a room across both revisions, rechecks main, then shifts traffic and repeats the smoke test. With closed-browser alerts on, it then moves their private service to the same image. On a failed promotion the script attempts to restore the previous revision. If a job is interrupted, inspect traffic manually. To restore a known good revision run `gcloud run services update-traffic wyklo --project="$PROJECT" --region=us-central1 --to-revisions="$PREVIOUS=100"`. Remove any leftover candidate tag and repeat the private smoke test. Rollback leaves Firestore data in place. Keep schema changes compatible with both revisions.

## Cloud SQL with Terraform

### Cost and capacity

Estimates use 730 hours at US central list rates, before credits, taxes and variable charges. Check the [SQL](https://cloud.google.com/sql/pricing), [Cloud Run](https://cloud.google.com/run/pricing), [load balancer](https://cloud.google.com/load-balancing/pricing) and [Armor](https://cloud.google.com/armor/pricing) tables before approval.

| Mode          | Baseline in us-central1 | What stays on                                                                                                                       |
| ------------- | ----------------------: | ----------------------------------------------------------------------------------------------------------------------------------- |
| Private Paper |              ~$27/month | Zonal shared-core PostgreSQL and 10 GiB SSD. Cloud Run can scale to zero. Shared CPU has no Cloud SQL SLA.                          |
| Public Paper  |              ~$55/month | Adds a global HTTPS forwarding rule, one standard Armor policy and four rules.                                                      |
| Public Live   |             ~$140/month | Replaces shared SQL with regional HA, 1 vCPU and 3.75 GiB plus HA storage. Keeps one Cloud Run instance warm to reduce cold starts. |

Actual bills include active CPU, requests, traffic, backups, logs, metrics, builds, images, state storage and provider usage. Shared IPs can hit rate limits. Armor throttling is approximate. Put separate quotas and spending alerts on provider accounts. Cloud billing alerts at 50%, 90%, 100% and forecast 100% go to billing recipients. The optional operator email also receives them and gets alerts for five 5xx responses in five minutes or SQL disk over 80% for five minutes. Confirm delivery. Alerts can lag and **do not stop spending**.

The service starts with at most three instances configured, 1,000 concurrent requests each, 1 vCPU, 512 MiB and four DB connections per instance. Budget for 12 pooled connections plus admin, rollout and burst headroom. [Cloud Run may briefly exceed the limit](https://cloud.google.com/run/docs/configuring/max-instances). Static requests skip database queries. The pool has a five-second checkout timeout. Private SQL traffic uses Direct VPC egress. External HTTPS uses Cloud Run's normal egress. There is no always-on VPC connector, NAT gateway, Redis or cluster.

Before increasing `max_instances`, replay representative traffic in Paper. Measure p95 response times, HTTP 429/5xx, SQL connections, CPU, disk and lock waits. Check `SHOW max_connections`. The configuration allows 1–8 instances. Raise SQL capacity first if saturated. Disk autogrowth stops at 50 GiB. Increase the limit before exhausting storage. Never drop unresolved order claims to save space.

## Prepare a reviewed release

1. Set up a dedicated project with USD billing, Service Usage, a regional Artifact Registry repository and an isolated GCS state bucket. Enable uniform bucket-level access, public access prevention, object versioning and a lifecycle rule for old versions. Grant the Terraform identity scoped access to state. State can include email addresses and infrastructure identifiers. Restrict state, logs, plan files and backups.
2. Use short-lived credentials through service account impersonation or [Workload Identity Federation](https://cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines). Separate image publishing, infrastructure administration and database migration identities. Restrict federation to the reviewed repository and protected release environment. Grant only the permissions needed, including billing budget management and service usage for the Terraform identity. Do not issue service account keys. The runtime identity has no deployment permissions.
3. Run `npm ci --ignore-scripts` and `npm run check` from a clean, reviewed checkout. For the integration suite set `WYKLO_TEST_DATABASE_URL` to a disposable local PostgreSQL 17 database named `wyklo_test` with `psql` on PATH and a test admin able to create roles. CI uses a loopback-only PostgreSQL service. It also runs `terraform validate` and mock plans without cloud credentials. Those cannot verify project policies, quotas or actual connectivity.
4. Build for Linux amd64 with `docker build --pull --platform linux/amd64 -t "$IMAGE_TAG" .`. Push to the regional repository, scan the image and use the resulting digest. The Docker allowlist excludes state, secrets, tests and downloaded market histories. Rotate base images and lockfiles as patches ship. Restrict registry writes and retain the previous release for rollback.
5. Run Terraform 1.14 from this directory using Application Default Credentials. Set `TF_VAR_project_id`, `TF_VAR_billing_account`, `TF_VAR_budget_usd` (whole USD), `TF_VAR_image` (regional `REGION-docker.pkg.dev/PROJECT/REPOSITORY/IMAGE@sha256:DIGEST`) and `TF_VAR_alert_email`. Set `TF_VAR_region` if changing the default. Reserve `10.80.0.0/24` plus a non-overlapping private service range. Review any overlap before connecting networks.

```sh
terraform init -backend-config="bucket=$STATE_BUCKET" -backend-config="prefix=wyklo/$ENVIRONMENT" -lockfile=readonly
terraform plan -out=release.tfplan
terraform show release.tfplan
```

Review the estimated cost, IAM and replacement actions before `terraform apply release.tfplan`. Keep `domain` unset and `live_trading` false for the first apply. Create the secrets `wyklo-helius-api-key` and `wyklo-birdeye-api-key` first and set their numeric versions in `TF_VAR_secret_versions`. Private Paper needs no other application secret. Only approved testers should have `roles/run.invoker`. Private mode uses the authenticated Cloud Run URL. Check that unauthenticated requests fail.

## Bootstrap PostgreSQL once

The database has no public IPv4. From an approved operator environment with a private route to the VPC, run the [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy) using a separate administrator identity. Use the instance connection name and runtime database username from Terraform outputs. Keep the proxy bound to loopback. If using IAM database authentication, configure an authorized migration user with database ownership and use `--auto-iam-authn`. Otherwise use the database owner's interactive prompt. Keep credentials out of command arguments, shell history, plans and CI.

```sh
cloud-sql-proxy --private-ip --address 127.0.0.1 --port 5433 "$INSTANCE_CONNECTION_NAME"
# In another shell from infra/gcp
psql -X -h 127.0.0.1 -p 5433 -U "$MIGRATION_USER" -d wyklo -v runtime="$DATABASE_USER" -f bootstrap.sql
```

The migration identity must own the dedicated database and schemas or have equivalent authority. The script revokes default public database access and grants runtime access to specific columns. Preserve explicit access for other authorized operators. Run the script before sending traffic. Reapplying it is safe for an unchanged schema. Use reviewed, backward-compatible migrations for future schema changes. The runtime uses short-lived IAM authentication through the Cloud SQL connector. It cannot migrate tables.

Verify authenticated `/app` externally. Reserve `/healthz` for the container probe. `/api/room` must answer 403, since rooms run only on Firestore. `/api/trade` must reject requests in Paper. Test a backup restore in isolation. Daily backups and transaction logs are retained for seven backups and seven days respectively. Old intent cleanup is sampled after settlement. Backups can retain records longer.

## Open public access in stages

1. Set `domain` to a controlled lowercase hostname. Review and apply a new plan in Paper. Point the DNS A record at `edge_ipv4`, remove stale AAAA records and wait for the managed certificate. There is no HTTP listener. The external HTTPS load balancer allows only intended paths through Cloud Armor. Public mode disables the default service URL and restricts ingress to internal and load-balancer traffic. Keep the project network trusted. Verify direct external access fails and HTTPS, rate limiting and security headers work. Keep sensitive data out of URLs, logs and tracing.
2. Before Live, enable `high_availability` and test regional failover, restore and recovery. Schedule the tier change for a maintenance window. Set `alert_email` and verify the channel. Create the Secret Manager secret `wyklo-jupiter-api-key` outside Terraform and add its numeric version for `JUPITER_API_KEY` to `secret_versions`. Live reads balances and transactions through the same Helius key as the charts. No secret payload belongs in state. Rotate by updating the version, verifying the new revision and retiring the old version after rollback is no longer needed.
3. Review provider terms, quotas, wallet validation and recovery with inert fixtures. The edge limits anonymous traffic by IP. It does not authenticate users. Confirm the old order path is drained before explicitly setting `live_trading = true`. Cloud Run starts with Paper selected even when Live is available.

**One authoritative order ledger.** An empty database is a fresh install. Do not run independent live writers against D1 and PostgreSQL or split traffic across incompatible modes. For a migration, stop new dispatch, drain requests, reconcile unknown receipts, copy and verify all intent hashes, timestamps and signatures, then switch one writer. Browser locks and recovery records are origin-specific. Never retry an uncertain fill automatically.

Roll back a compatible image against the same current database. Retain prior hashed assets for existing tabs or require a safe reload before rollout. A database restore can lose recent claims. Reconcile first. Disabling Live blocks status and cancellation routes and does not cancel existing triggers. Maintain a separate verified recovery and cancellation path. For suspected credential exposure, stop new submissions, rotate affected credentials and review restricted audit logs.
