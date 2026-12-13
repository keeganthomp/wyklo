# Security and deployment

Keep credentials in the hosting provider's secret store. Local development uses the loopback interface by default. Keep it private. The preview accepts optional environment variables for provider access. Do not put secrets in source, frontend build definitions, static files, screenshots, issues or logs.

| Worker setting    | Purpose                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB`              | D1 binding. Apply all migrations in `drizzle` in order before routing trade requests. A missing database must prevent dispatch.                                     |
| `JUPITER_API_KEY` | Server-only Jupiter key with Swap and Trigger permissions. Trigger V2 requires authorization. Keyless requests are subject to provider availability and throttling. |
| `SOLANA_RPC_URL`  | Optional HTTPS mainnet RPC endpoint. The default public endpoint can throttle balance and transaction lookups.                                                      |

For Cloud Run, follow the [Google Cloud runbook](infra/gcp/README.md). Use separate projects and identities per environment. Keep Terraform state, plans and deployment credentials outside Git. Never share credentials across staging and production. The database bootstrap is for a dedicated database and revokes default access. The runtime has no schema management privileges.

Never configure a wallet seed, private key or signing service. The user's wallet signs the original transaction. The Worker receives signed bytes in transit. Never log request bodies, authorization headers, RPC URLs, signed transactions or room links. A public Solana transaction signature can reveal on-chain financial activity. Protect database access and backups accordingly.

## Review before a public source release

- Run `npm ci` and `npm run check` on a full Git clone. The offline pattern scan is a first pass. Review history, assets, redistribution rights, lockfile changes and the bundle independently. Keep deployment identifiers, provider credentials and downloaded candle histories out of Git. For the Worker deploy only `dist/server/index.js` with your own bindings. For Cloud Run deploy a reviewed image digest.
- Run tests with inert fixtures. The Node preview and Cloud Run default to Paper. Enabling Live sends real mainnet requests even with a temporary database. Use Paper for UI tests. Test any funded integration separately with an isolated wallet and explicit approval.
- Enforce provider quotas and rate limits at the edge. The public API restricts upstream routes and RPC methods. It does not authenticate anonymous read traffic. Wallet signature verification proves control over the transaction signer. It does not independently audit third-party instructions or bind every client-supplied display field.
- For a suspected incident, disable affected provider keys, rotate credentials and review historical access before publishing. Report privately to the operator. Use GitHub’s private vulnerability reporting when available. Omit credentials, raw payloads, room links and wallet activity from public issues.
