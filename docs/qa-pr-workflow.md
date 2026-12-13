# QA pull request workflow

How a bug fix goes from issue to merged PR, with one owner and one QA programmer.

## Roles

- **QA** finds bugs, files issues, fixes them with a coding agent on a fork,
  tests the fix, and opens the pull request.
- **Owner** reviews the diff, approves, and merges. Only the owner merges.

## Standard flow

1. QA files an issue with the bug report form (repro, expected numbers, severity).
2. QA's coding agent fixes it on QA's fork, branching from latest `main`.
3. QA runs `npm install`, `npm run build`, `npm test`, and re-runs the issue repro.
4. QA opens a PR against `main` with `Closes #N` in the description.
5. CI (`build-test`) runs by itself. It is a required check, so a red PR cannot merge.
6. Owner reviews the diff, then approves and squash-merges.
7. The issue closes automatically at merge time.

## Rules

- One issue, one PR. Keep the diff small. Add a regression test.
- Do not edit `packages/*`, `mybacktests/tools/*`, `.github/`, `AGENTS.md`, or
  `CLAUDE.md` without asking first. These need an owner review (CODEOWNERS).
- `packages/*` and `mybacktests/tools/*` are synced from the private upstream
  repo. A fix merged here is overwritten at the next sync. Treat such PRs as
  patch proposals: the owner lands the fix upstream and credits QA.
- Rework happens in the same PR. Do not open a second PR for the same issue.

## When it is not a clean accept

- **Small correction:** owner clicks Request changes. QA pushes to the same
  branch, CI re-runs, owner approves. The owner cannot push to QA's fork.
- **Rework needed:** same as above. The issue stays open.
- **Rejected:** owner closes the PR with a one-line reason. The issue stays open.
- **Merged but still broken:** reopen the issue, add the `retest-failed` label,
  and QA sends a follow-up PR.

## When the issue closes

GitHub closes an issue only when a PR whose description contains
`Closes #N` (or `Fixes #N` / `Resolves #N`) is merged into `main`.
Closing the PR without merging never closes the issue.

## Protection currently on main

- Required check: `build-test`
- Required reviews: 1 approval, plus a code-owner review for protected paths
- QA holds the Triage role: can file, label and close issues, and open fork PRs.
  QA cannot push to the repository or merge PRs.
