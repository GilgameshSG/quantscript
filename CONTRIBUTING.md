# Contributing to QuantScript

Thanks for helping improve QuantScript. This guide keeps reports and pull
requests easy to act on.

## Reporting bugs

Use the bug report form (New issue -> Bug report). The short version:

- **One defect per issue.** If you found five problems, file five issues.
  Each can then be fixed and closed on its own.
- **Keep it short.** A minimal repro and the actual numbers are worth more
  than a long write-up. A few lines that show the bug beat pages of context.
- **Pull latest `main` first**, and search open and closed issues. It may
  already be fixed or reported.
- **Include the commit you tested** (`git rev-parse --short HEAD`), the exact
  commands or `.qs` snippet (with `--from/--to` if a backtest), and expected
  vs actual results with numbers.
- **Never include secrets**: no credentials, API keys, or live account
  numbers.

Scope: this repo covers the SDK packages (lang, ta, sim-broker, data,
analytics, journal), the backtest tooling, and the docs/examples. Problems
with the hosted platform (quantscript.com) or DemoTrader can also be filed
here - pick "platform" in the Area field or start the title with
`[demotrader]`, and we will route it. Findings that need private details
(live accounts, credentials, security issues) should go to the maintainers
directly instead of a public issue.

## Submitting a pull request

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

- Plain English, short sentences. Numbers over adjectives.
- Match the surrounding code style; no drive-by refactors.
- Docs and examples must run as written - test any command you add.

## Questions

Not sure if something is a bug? Open an issue anyway with what you saw - a
short question is fine. For anything security-sensitive, contact the
maintainers privately instead of opening a public issue.