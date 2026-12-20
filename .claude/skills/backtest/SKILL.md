---
name: backtest
description: Run QuantScript (.qs) strategy backtests in this repo via either the CLI interpreter (node packages/lang/dist/cli/index.js run1) or the standalone .mjs port produced by mybacktests/tools/qsto.mjs, and generate Markdown reports from the JSONL journal via mybacktests/tools/parse-results.mjs. Use whenever asked to backtest a strategy, test a date range, compare cost models, import OHLC parquet data, or validate strategy results.
---

# QuantScript Backtest

> **Canonical full reference:** Read `.agents/skills/backtest/SKILL.md` for complete flag tables, OHLC CSV-to-parquet import instructions, and JSONL journal schemas. Keep this entrypoint concise so both skill roots stay in sync.

## Quick workflow

1. **Choose the date window** (both pipelines are inclusive on both ends: `from <= time <= to`).
   - CLI `run1`: integer Unix seconds UTC (`--from 1588291200 --to 1785542400`).
   - `.mjs` port: `YYYY-MM` strings (`--from 2020-05 --to 2026-07`; `--to` covers the entire named month up to the first second of the next month inclusive).
2. **Option A (CLI interpreter, ground truth; supports repeatable `--input "<Title>=<value>"` overrides):**
   ```bash
   node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-2-trend-follow.qs \
     --file mybacktests/ohlc --fill-file mybacktests/ohlc \
     --symbol XAUUSD --timeframe 15m \
     --from 1588291200 --to 1785542400 \
     --snapshot-freq daily --jsonl-trades \
     --journal-dir mybacktests/qs/runs \
     --journal-name example-2-trend-follow_cli.jsonl \
     --quiet --summary-json
   ```
3. **Option B (`.mjs` port via `qsto.mjs`, faster for sweeps):**
   ```bash
   node mybacktests/tools/qsto.mjs mybacktests/qs/example-2-trend-follow.qs
   node mybacktests/qs/example-2-trend-follow.mjs \
     --jsonl --jsonl-trades --runs-dir mybacktests/qs/runs \
     --from 2020-05 --to 2026-07
   ```
4. **Parse the JSONL journal into a Markdown report:**
   ```bash
   node mybacktests/tools/parse-results.mjs mybacktests/qs/runs/<run>.jsonl
   ```

## Core invariants

- **JSONL journal is the sole source of truth.** Always parse results via `parse-results.mjs`, never console stdout or PowerShell `ConvertFrom-Json`.
- **Pass `--jsonl-trades`** whenever you need per-month trade counts and Trade Fill Analysis in `parse-results.mjs` (default journal tier is summary-only).
- **Never edit `.qs`/`.mjs` for scheduling:** pass date ranges, symbols, and data dirs as CLI flags.
- **Never pipe a run through `Select-Object -First N`** on Windows PowerShell (it terminates the backtest mid-run).
- **Report Max Drawdown (mark-to-market / `maxDrawdownOpen`)** alongside Net P&L and the monthly equity table.
