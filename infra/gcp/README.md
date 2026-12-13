# Wyklo on Google Cloud

Deploy one region per environment, with a dedicated project and database. Start privately in Paper. This directory defines infrastructure. It has no production identifiers, provider credentials, deployment workflow or migration of existing D1 data.

## Cost and capacity

Estimates use 730 hours at US central list rates, before credits, taxes and variable charges. Check the [SQL](https://cloud.google.com/sql/pricing), [Cloud Run](https://cloud.google.com/run/pricing), [load balancer](https://cloud.google.com/load-balancing/pricing) and [Armor](https://cloud.google.com/armor/pricing) tables before approval.

| Mode          | Baseline in us-central1 | What stays on                                                                                                                       |
| ------------- | ----------------------: | ----------------------------------------------------------------------------------------------------------------------------------- |
| Private Paper |              ~$27/month | Zonal shared-core PostgreSQL and 10 GiB SSD. Cloud Run can scale to zero. Shared CPU has no Cloud SQL SLA.                          |
| Public Paper  |              ~$56/month | Adds a global HTTPS forwarding rule, one standard Armor policy and five rules.                                                      |
| Public Live   |             ~$140/month | Replaces shared SQL with regional HA, 1 vCPU and 3.75 GiB plus HA storage. Keeps one Cloud Run instance warm to reduce cold starts. |

Actual bills include active CPU, requests, traffic, backups, logs, metrics, builds, images, state storage and provider usage. Shared IPs can hit rate limits. Armor throttling is approximate. Put separate quotas and spending alerts on provider accounts. Cloud billing alerts at 50%, 90%, 100% and forecast 100% go to billing recipients. The optional operator email also receives them and gets alerts for five 5xx responses in five minutes or SQL disk over 80% for five minutes. Confirm delivery. Alerts can lag and **do not stop spending**.

The service starts with at most three instances configured, 32 concurrent requests each, 1 vCPU, 512 MiB and four DB connections per instance. Budget for 12 pooled connections plus admin, rollout and burst headroom. [Cloud Run may briefly exceed the limit](https://cloud.google.com/run/docs/configuring/max-instances). Static requests skip database queries. The pool has a five-second checkout timeout. Private SQL traffic uses Direct VPC egress. External HTTPS uses Cloud Run's normal egress. There is no always-on VPC connector, NAT gateway, Redis or cluster.

Before increasing `max_instances`, replay representative room traffic in Paper. Measure p95 response times, HTTP 429/5xx, SQL connections, CPU, disk and lock waits. Check `SHOW max_connections`. The configuration allows 1–8 instances. Raise SQL capacity first if saturated. Disk autogrowth stops at 50 GiB. Increase the limit before exhausting storage. Never drop unresolved order claims to save space.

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

Review the estimated cost, IAM and replacement actions before `terraform apply release.tfplan`. Keep `domain` unset and `live_trading` false for the first apply. No one needs an application secret to deploy private Paper. Only approved testers should have `roles/run.invoker`. Private mode uses the authenticated Cloud Run URL. Check that unauthenticated requests fail.

## Bootstrap PostgreSQL once

The database has no public IPv4. From an approved operator environment with a private route to the VPC, run the [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy) using a separate administrator identity. Use the instance connection name and runtime database username from Terraform outputs. Keep the proxy bound to loopback. If using IAM database authentication, configure an authorized migration user with database ownership and use `--auto-iam-authn`. Otherwise use the database owner's interactive prompt. Keep credentials out of command arguments, shell history, plans and CI.

```sh
cloud-sql-proxy --private-ip --address 127.0.0.1 --port 5433 "$INSTANCE_CONNECTION_NAME"
# In another shell from infra/gcp
psql -X -h 127.0.0.1 -p 5433 -U "$MIGRATION_USER" -d wyklo -v runtime="$DATABASE_USER" -f bootstrap.sql
```

The migration identity must own the dedicated database and schemas or have equivalent authority. The script revokes default public database access and grants runtime access to specific columns. Preserve explicit access for other authorized operators. Run the script before sending traffic. Reapplying it is safe for an unchanged schema. Use reviewed, backward-compatible migrations for future schema changes. The runtime uses short-lived IAM authentication through the Cloud SQL connector. It cannot migrate tables.

Verify authenticated `/healthz`, which checks HTTP availability only. Then exercise room creation, drawing access and concurrent joins through `/api/room` to verify database grants. `/api/trade` must reject requests in Paper. Test a backup restore in isolation. Daily backups and transaction logs are retained for seven backups and seven days respectively. Expired rooms are removed on later creation and old intent cleanup is sampled after settlement. Backups can retain records longer.

## Open public access in stages

1. Set `domain` to a controlled lowercase hostname. Review and apply a new plan in Paper. Point the DNS A record at `edge_ipv4`, remove stale AAAA records and wait for the managed certificate. There is no HTTP listener. The external HTTPS load balancer allows only intended paths through Cloud Armor. Public mode disables the default service URL and restricts ingress to internal and load-balancer traffic. Keep the project network trusted. Verify direct external access fails and HTTPS, room sharing, rate limiting and security headers work. Keep sensitive data out of URLs, logs and tracing. Room links use URL fragments.
2. Before Live, enable `high_availability` and test regional failover, restore and recovery. Schedule the tier change for a maintenance window. Set `alert_email` and verify the channel. Create separate Secret Manager secrets `wyklo-jupiter-api-key` and `wyklo-solana-rpc-url` outside Terraform, using a dedicated HTTPS RPC endpoint. Set `secret_versions` to the numeric versions for `JUPITER_API_KEY` and `SOLANA_RPC_URL`. No secret payload belongs in state. Rotate by updating the version, verifying the new revision and retiring the old version after rollback is no longer needed.
3. Review provider terms, quotas, wallet validation and recovery with inert fixtures. The edge limits anonymous traffic by IP. It does not authenticate users. Confirm the old order path is drained before explicitly setting `live_trading = true`. Cloud Run starts with Paper selected even when Live is available.

**One authoritative order ledger.** An empty database is a fresh install. Do not run independent live writers against D1 and PostgreSQL or split traffic across incompatible modes. For a migration, stop new dispatch, drain requests, reconcile unknown receipts, copy and verify all intent hashes, timestamps and signatures, then switch one writer. Preserve or retire existing room links explicitly. Browser locks and recovery records are origin-specific. Never retry an uncertain fill automatically.

Roll back a compatible image against the same current database. Retain prior hashed assets for existing tabs or require a safe reload before rollout. A database restore can lose recent claims. Reconcile first. Disabling Live blocks status and cancellation routes and does not cancel existing triggers. Maintain a separate verified recovery and cancellation path. For suspected credential exposure, stop new submissions, rotate affected credentials and review restricted audit logs.
