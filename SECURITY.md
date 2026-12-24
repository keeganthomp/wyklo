# Security and deployment

## Reporting a vulnerability

[Report it privately on GitHub](https://github.com/keeganthomp/wyklo/security/advisories/new). Do not open a public issue, pull request or discussion.

Include:

- What an attacker could do, and what they would need first.
- Steps to reproduce it, using Paper mode and inert fixtures.
- The affected page, endpoint or file, and the commit if you know it.
- A suggested fix, if you have one.

Leave out working credentials, raw payloads, room links and wallet activity, even in a private report. Test against your own local copy, never against other people's rooms, wallets or funds.

## Configuration

Keep credentials in the hosting provider's secret store. Local development uses the loopback interface by default. Keep it private. The preview accepts optional environment variables for provider access. Do not put secrets in source, frontend build definitions, static files, screenshots, issues or logs.

| Server setting    | Purpose                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HELIUS_API_KEY`  | Server-only Helius key for the live price stream and every other Solana read. The Node server needs it to start.                                                    |
| `BIRDEYE_API_KEY` | Server-only Birdeye key for candles and volume. The Node server needs it to start.                                                                                  |
| `DB`              | D1 binding for the order ledger. Apply the migration in `drizzle` before routing trade requests. A missing database must prevent dispatch.                          |
| `JUPITER_API_KEY` | Server-only Jupiter key with Swap and Trigger permissions. Trigger V2 requires authorization. Keyless requests are subject to provider availability and throttling. |

For Cloud Run, follow the [Google Cloud runbook](infra/gcp/README.md). Use separate projects and identities per environment. Keep Terraform state, plans and deployment credentials outside Git. Never share credentials across staging and production. The SQL bootstrap is for a dedicated database and revokes default access. The runtime has no schema management privileges.

Stage Firestore Paper privately. Before allowing public charts, verify that every serving revision requires signed invitations and has `EDGE_KEY` set. Anyone can start a room, and the limits on that need the visitor’s network, which only Cloudflare can supply. Without the key the server refuses new rooms. Never allow direct client access to Firestore. Origin checks and throttles alone cannot authenticate a client. The room handler verifies credentials before storage. The [spending limit](src/shared/limits.ts) caps what rooms can cost, even against many networks at once. Anyone with a valid guest link can join and chat. If a link leaks, the host can close the room to new people, remove anyone, or end it. A separate session secret and signed seat token protect member operations. Paper holds market data keys only. It refuses trading credentials and blocks trade requests even with a valid service identity.

## Public contributions and releases

Pull requests run checks on GitHub-hosted runners with a read-only token and disposable databases. Require approval for workflows from all outside contributors. Review the proposed workflow, build scripts, tests and dependencies before approving a run. Keep production credentials out of repository secrets, CI caches and artifacts.

Only the repository owner can trigger the production job, including reruns. It requires a push to `main`, successful checks, a non-fork repository and an explicit deployment opt-in. A merge by the owner is a trusted push. Review all code that will run during the release, especially the workflow and release scripts, before merging. Organization-owned deployments need a separate trusted release policy.

Protect `main` and restrict the production environment to that branch. Use a dedicated Workload Identity provider restricted by numeric owner and repository, workflow, event, ref and environment. Never give a pull request or fork the production environment. To freeze releases, disable the repository opt-in and revoke the provider's impersonation binding.

Never configure a wallet seed, private key or signing service that can move a user's funds. The one signing service allowed is [Kora](infra/kora), whose wallet only pays network fees and keeps its key in a KMS. The user's wallet signs the original transaction. The Worker receives signed bytes in transit. Never log request bodies, authorization headers, RPC URLs, signed transactions or room links. A public Solana transaction signature can reveal on-chain financial activity. Protect database access and backups accordingly.

## Review before a public source release

- Run `npm ci` and `npm run check` on a full Git clone. The offline pattern scan is a first pass. Review history, assets, redistribution rights, lockfile changes and the bundle independently. Keep deployment identifiers, provider credentials out of Git. For the Worker deploy only `dist/server/index.js` with your own bindings. For Cloud Run deploy a reviewed image digest.
- Run tests with inert fixtures. The Node preview and Cloud Run default to Paper. Enabling Live sends real mainnet requests even with a temporary database. Use Paper for UI tests. Test any funded integration separately with an isolated wallet and explicit approval.
- Enforce provider quotas and rate limits at the edge. The public API restricts upstream routes and RPC methods. It does not authenticate anonymous read traffic. Wallet signature verification proves control over the transaction signer. It does not independently audit third-party instructions or bind every client-supplied display field.
- For a suspected incident, disable affected provider keys, rotate credentials and review historical access before publishing.
