# Contributing to QuantScript

Thanks for helping improve QuantScript. This guide keeps reports and pull
requests easy to act on.

## Reporting bugs

Use the bug report form (New issue -> Bug report). The short version:

- **One defect per issue.** If you found five problems, file five issues.
  Each can then be fixed and closed on its own. If one root cause shows
  several symptoms, list each symptom as its own sub-item line so a re-test
  can confirm them one by one.
- **Keep it short.** A minimal repro and the actual numbers are worth more
  than a long write-up. A few lines that show the bug beat pages of context.
- **Pull latest `main` first**, and search open and closed issues. It may
  already be fixed or reported.
- **Include the commit you tested** (`git rev-parse --short HEAD`), the exact
  commands or `.qs` snippet (with `--from/--to` if a backtest), and expected
  vs actual results with numbers.
- **State the expected correct result as exact numbers or strings**, so a fix
  can be verified by diffing expected against actual - not just "it should
  work".
- **Make the repro deterministic.** Write commands exactly as they should be
  run. For hosted platform problems, paste the API response or the exact
  on-screen numbers as well, so the report can be re-tested without a human
  clicking through the UI.
- **Rate severity by impact**: wrong money numbers or data loss are Critical;
  a broken feature with no workaround is High; wrong behavior with a
  workaround is Medium; cosmetic or rare edge cases are Low.
- **Never include secrets**: no credentials, API keys, or live account
  numbers.

Reports that follow these rules are machine-actionable: our triage and fix
tooling can route them, reproduce them, and verify a fix without follow-up
questions. That is the quality bar - the bug report form asks for these
fields directly.

### Writing the problem summary

The summary (the "What is wrong" field and the issue title) is the part
everyone reads, and often the only part a non-technical reader sees. Always
write it in plain, simple English:

- Short sentences. One idea each.
- Everyday words. No internal names, no jargon, no code words.
- Say what the user can see, not how the code works.
- Numbers instead of adjectives.
- Keep the technical detail (file paths, function names, SQL, log lines) in
  the repro and output sections, where the fix needs it.

| Avoid | Use |
| --- | --- |
| "Leaderboard refresh cron returns errors for rows whose broker account `linkState` is `closed`" | "Three old strategies on the leaderboard cannot be updated, so their profit numbers are stuck at 8 December" |
| "Performance report does not filter candles before the deployment creation time" | "A strategy started 2 minutes ago shows results from 25 days before it existed" |

The same rule applies to the title, the repro description, and any comment you
add to an issue.

### Writing the closing summary

When you close an issue, add a short comment in the same plain, simple
English. Say what changed from the user's point of view, or how it was fixed:

- Short sentences. One idea each.
- Everyday words. No internal names, no jargon, no code words.
- Say what the user can see now, not how the code works.
- Numbers instead of adjectives.
- Keep the technical detail (file paths, function names, commit or PR links)
  in the same comment, below the plain summary, where it can still be found.
- If the issue was not fixed (for example, it turned out not to be a bug),
  say that plainly and why.

| Avoid | Use |
| --- | --- |
| "Fixed `linkState` guard in the refresh handler; cron now skips closed rows" | "Old strategies on the leaderboard update again. Profit numbers are no longer stuck at 8 December." |
| "Render pipeline now clamps candle window to `deployment.createdAt`" | "A new strategy only shows results from after it started. The extra 25 days are gone." |

If the fix is not yet verified against the reporter's repro, say so instead of
calling it closed.

Scope: this repo covers the SDK packages (lang, ta, sim-broker, data,
analytics, journal), the backtest tooling, and the docs/examples. Problems
with the hosted platform (quantscript.com) or DemoTrader can also be filed
here - pick "platform" in the Area field or start the title with
`[demotrader]`, and we will route it. Findings that need private details
(live accounts, credentials, security issues) should go to the maintainers
directly instead of a public issue.

## Submitting a pull request

See [docs/qa-pr-workflow.md](docs/qa-pr-workflow.md) for how a fix moves from
issue to merged PR: roles, review steps, and what happens when a change needs
rework or is rejected.

1. Fork the repo and create a branch from `main`.
2. Make one focused change per PR. Link the issue it fixes
   (`Fixes #123`) so the repro and discussion stay in one place.
3. Build and test before submitting:

   ```bash
   npm install
   npm run build
   npm test
   ```

4. Add or update a test when you fix a bug, so it stays fixed.
5. Keep the diff small. Skip unrelated cleanup, reformatting, and generated
   files (dist/, runs/, journals).

Note on the core packages: `packages/*` and `mybacktests/tools/qsto.mjs` are
maintained upstream and synced into this repo. PRs against them are welcome,
but may be re-implemented upstream rather than merged as-is - the fix will
still land, and you will be credited in the issue.

## Style

- Plain English, short sentences. Numbers over adjectives. For bug reports,
  see "Writing the problem summary" above.
- Match the surrounding code style; no drive-by refactors.
- Docs and examples must run as written - test any command you add.

## Questions

Not sure if something is a bug? Open an issue anyway with what you saw - a
short question is fine. For anything security-sensitive, contact the
maintainers privately instead of opening a public issue.