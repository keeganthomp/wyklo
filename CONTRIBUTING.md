# Contributing

Bug reports, ideas and pull requests are welcome. Only the maintainer can merge. Report security problems [privately](SECURITY.md#reporting-a-vulnerability).

## Set up

Use Node 24 and a full Git clone. The secret scan reads the whole history, so a shallow clone is not enough.

```sh
npm ci --ignore-scripts
npm run check
```

The [README](README.md#develop) covers the local preview and [the architecture page](docs/architecture.md#where-to-make-changes) says where to make changes. [AGENTS.md](AGENTS.md) has the conventions, for people as well as coding agents.

## What the checks cover

`npm run check` runs the following checks in order. GitHub Actions runs the same command on pull requests and pushes to `main`. CI also runs the PostgreSQL integration tests, production dependency audit, Docker build and Terraform validation with mock plans. Changes to the vault, its fee gate or the app's vault code must also pass the vault's proofs and attack tests. Run `npm run format` to apply formatting locally.

| Command                          | Checks                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run typecheck`              | Strict TypeScript for browser, Worker and Node tooling. Missing returns, unused locals and unused parameters fail the check.                                                   |
| `npm run lint`                   | Oxlint with warnings treated as errors, including shadowed variables, duplicate imports, circular dependencies, explicit `any` and type suppression comments.                  |
| `npm run unused`                 | Knip follows production, tool and test entry points to find unused files, exports, class members, types and dependencies. Review dynamic imports before deleting flagged code. |
| `npm run format:check`           | Prettier verifies source, tests, configuration and docs.                                                                                                                       |
| `npm test`                       | Offline tests run against the source with simulated provider responses, temporary signing keys and SQLite. Room tests run when the Firestore emulator is up, as it is in CI.   |
| `npm run build`                  | esbuild produces the Worker and reports gzipped startup size. `npm run build:cloud` builds the Node version.                                                                   |
| `node scripts/check-secrets.mjs` | Checks the working tree, Git history and both builds for common credential patterns. Manual review is still required before a public release.                                  |

## Open a pull request

- Open an issue before a large change, so the approach is agreed before you write it.
- Keep each pull request small and about one thing.
- `npm run check` must pass. CI runs it again with a few more checks, once the maintainer approves the run.
- Always include before and after screenshots when the interface changes. Keep room links and wallet details out of them.
- Never commit keys, tokens, room links or wallet activity. If you do, revoke the credential first. Deleting the commit is not enough.
- Test with inert fixtures and Paper mode only. Never sign or send a real transaction.

Contributions are covered by the [MIT license](LICENSE).
