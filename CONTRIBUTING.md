# Contributing

Bug reports, ideas and pull requests are welcome. Only the maintainer can merge. Report security problems [privately](SECURITY.md#reporting-a-vulnerability).

## Set up

Use Node 24 and a full Git clone. The secret scan reads the whole history, so a shallow clone is not enough.

```sh
npm ci --ignore-scripts
npm run check
```

The [README](README.md#develop) covers the local preview and [where to make changes](README.md#where-to-make-changes). [AGENTS.md](AGENTS.md) has the conventions, for people as well as coding agents.

## Open a pull request

- Open an issue before a large change, so the approach is agreed before you write it.
- Keep each pull request small and about one thing.
- `npm run check` must pass. CI runs it again with a few more checks, once the maintainer approves the run.
- Always include before and after screenshots when the interface changes. Keep room links and wallet details out of them.
- Never commit keys, tokens, room links or wallet activity. If you do, revoke the credential first. Deleting the commit is not enough.
- Test with inert fixtures and Paper mode only. Never sign or send a real transaction.

Contributions are covered by the [MIT license](LICENSE).
