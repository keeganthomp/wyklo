# Security and deployment

Keep credentials in the hosting provider's secret store. Local development uses the loopback interface by default. Keep it private. The preview accepts optional environment variables for provider access. Do not put secrets in source, frontend build definitions, static files, screenshots, issues or logs.

| Worker setting    | Purpose                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DB`              | D1 binding. Apply all migrations in `drizzle` in order before routing trade requests. A missing database must prevent dispatch.                                     |
| `JUPITER_API_KEY` | Server-only Jupiter key with Swap and Trigger permissions. Trigger V2 requires authorization. Keyless requests are subject to provider availability and throttling. |
| `SOLANA_RPC_URL`  | Optional HTTPS mainnet RPC endpoint. The default public endpoint can throttle balance and transaction lookups.                                                      |

Never configure a wallet seed, private key or signing service. The user's wallet signs the original transaction. The Worker receives signed bytes in transit. Never log request bodies, authorization headers, RPC URLs, signed transactions or room links. A public Solana transaction signature can reveal on-chain financial activity. Protect database access and backups accordingly.

## Review before a public source release

- Run `npm ci` and `npm run check` on a full Git clone. The offline pattern scan is a first pass. Review history, assets, redistribution rights, lockfile changes and the bundle independently. Keep deployment identifiers, provider credentials and downloaded candle histories out of Git. The public build has no hosting manifest. Deploy only the generated `dist/server/index.js` with your own bindings.
- Run tests with inert fixtures. Local development uses a temporary database but live APIs still target mainnet. Use Paper for UI tests. Test any funded integration separately with an isolated wallet and explicit approval.
- Enforce provider quotas and rate limits at the edge. The public API restricts upstream routes and RPC methods. It does not authenticate anonymous read traffic. Wallet signature verification proves control over the transaction signer. It does not independently audit third-party instructions or bind every client-supplied display field.
- For a suspected incident, disable affected provider keys, rotate credentials and review historical access before publishing. Report privately to the operator. Use GitHub’s private vulnerability reporting when available. Omit credentials, raw payloads, room links and wallet activity from public issues.
