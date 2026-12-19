---
name: fetch-demotrader-ohlc
description: Download OHLC candle data from the DemoTrader candle host (candles.demotrader.net /ohlc) via mybacktests/tools/fetch-ohlc.mjs and save it as monthly parquet files in mybacktests/ohlc matching the repo dataset's exact structure. Use when asked to fetch, download, or extend OHLC or candle data, fill missing months in mybacktests/ohlc, or add a symbol/timeframe to the parquet dataset.
---

# Fetch OHLC Data (DemoTrader)

> **Canonical full reference:** Read `.agents/skills/fetch-demotrader-ohlc/SKILL.md` for the full API contract (case map, error codes, paging semantics) and output-structure rules. Keep this entrypoint concise so both skill roots stay in sync.

## Quick workflow

1. **Run from the repo root:**
   ```bash
   node mybacktests/tools/fetch-ohlc.mjs \
     --symbol XAUUSD --timeframe 15m --from 2026-09 --to 2026-11
   ```
2. `--from`/`--to` are inclusive months (`YYYY-MM`); `--force` refetches months
   whose parquet already exists (default: skip). Prints `WROTE` / `SKIP` /
   `EMPTY` per month plus a summary.

## Core invariants

- **Output must match the shipped dataset:** `timestamp` INT64 +
  `open`/`high`/`low`/`close` DOUBLE (all OPTIONAL), **no volume column**,
  footer `key_value_metadata` = `symbol` + `timeframe` only, filename
  `{SYMBOL}_{TF}_{YYYY-MM}.parquet`, rows ascending. The script
  conformance-checks every file after writing and refuses non-conforming ones.
- **Never route downloads through `mybacktests/tools/csv-to-parquet.mjs`** —
  its output (volume column, REQUIRED timestamp, comment metadata in footer)
  does not match the shipped months.
- Timeframe words are case-sensitive (`1m` vs `1M`).
- Empty `values` with `status: "ok"` means "no bars in the window", not an
  error. The current month is partial — re-run with `--force` after month end.

Full API docs: `https://candles.demotrader.net/docs`.
