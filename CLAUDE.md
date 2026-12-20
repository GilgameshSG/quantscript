# CLAUDE.md

Project instructions for Claude Code in the QuantScript repository. Complements `AGENTS.md` (generic agent orientation) and `README.md` (human overview).

## Overview

QuantScript is an open-source trading SDK by **Gilgamesh Pte. Ltd.** (Singapore). It provides the `.qs` strategy language (JavaScript-compatible DSL), an offline backtesting engine, and a simulated broker (`SimEngine` / `SimBroker`). There is no live trading code in this repository.

## Repository layout

| Path | Purpose |
|---|---|
| `packages/lang/` | Lexer, parser, interpreter, and backtest CLI (`node packages/lang/dist/cli/index.js run1`) |
| `packages/ta/` | Technical indicators (`sma`, `ema`, `ewma`, `nz`, `rsi`, `atr`, `kc`, `bbands`, `supertrend`, ...) |
| `packages/data/` | Candle adapters (parquet and CSV loaders) |
| `packages/journal/` | Structured JSONL run journal writer |
| `packages/analytics/` | Trade and risk performance metrics |
| `packages/sim-broker/` | Simulated broker (`SimEngine` and `SimBroker`) |
| `mybacktests/qs/` | Strategy sources (`.qs`) and generated `.mjs` ports |
| `mybacktests/ohlc/` | Monthly parquet data (`{SYMBOL}_{TF}_{YYYY-MM}.parquet`, ships `XAUUSD_15m` from `2020-05`) |
| `mybacktests/tools/` | `qsto.mjs` (converter), `parse-results.mjs` (journal report), `csv-to-parquet.mjs`, `fetch-ohlc.mjs` (DemoTrader OHLC downloader) |
| `.agents/skills/` | Canonical agent skills (`backtest/SKILL.md`) |
| `.claude/skills/` | Claude Code auto-discovered skills (see Skills below) |

## Build and test

Requires Node.js >= 22 (see `.nvmrc`).

```bash
npm install
npm run build      # Builds data -> journal -> analytics -> ta -> sim-broker -> lang
npm test           # Runs Vitest across all 6 packages
npx vitest run --root packages/<name>   # Single package tests
```

## Running backtests

Two parity-tested pipelines share the strategy body, broker cost model, data, and JSONL journal format:

1. **CLI interpreter (`run1`)** runs `.qs` directly (`run` is live-only) and accepts repeatable `--input "<Title>=<value>"` overrides:
   ```bash
   node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-2-trend-follow.qs \
     --file mybacktests/ohlc --symbol XAUUSD --timeframe 15m \
     --from 1588291200 --to 1785542400 \
     --snapshot-freq daily --jsonl-trades \
     --journal-dir mybacktests/qs/runs --quiet --summary-json
   ```
2. **Standalone `.mjs` port (`qsto.mjs`)** converts `.qs` to fast JS and exposes `input.*` declarations as CLI flags (e.g. `--fastlen`, `--slowlen`, `--lotsize`):
   ```bash
   node mybacktests/tools/qsto.mjs mybacktests/qs/example-2-trend-follow.qs
   node mybacktests/qs/example-2-trend-follow.mjs \
     --jsonl --jsonl-trades --runs-dir mybacktests/qs/runs \
     --from 2020-05 --to 2026-07
   ```
3. **Parse results from the JSONL journal** (the sole source of truth):
   ```bash
   node mybacktests/tools/parse-results.mjs mybacktests/qs/runs/<run>.jsonl
   ```

## Date window conventions

Both pipelines are **inclusive on both ends** (`from <= time <= to`):

- **CLI `run1`:** `--from` and `--to` require **integer Unix seconds (UTC)**. ISO date strings (`2026-08-01`) exit with code `2`. Subtract `1` second from `--to` to stop before a month boundary (e.g. `1785542399` ends `2026-07-31 23:59:59Z`).
- **`.mjs` port:** `--from` and `--to` take `YYYY-MM` strings. `--to YYYY-MM` covers the entire named month up to the first second of the next month inclusive (so `--to 2026-07` matches CLI `--to 1785542400`, which is `2026-08-01T00:00:00Z`).
- Never edit `.qs` or `.mjs` files to change date ranges, data dirs, or symbols; always pass CLI flags.

## Common gotchas

- **Indicator signatures and tuple orders:**
  - `ta.kc(high, low, close, length, mult?)` requires **5 arguments** and returns `[lower, middle, upper]`.
  - `ta.bbands(source, length, mult?)` returns **`[lower, middle, upper]`** (opposite of Pine Script's `[middle, upper, lower]`).
  - `ta.supertrend(factor, length, high, low, close)` puts `factor, length` first; `dir == -1` is bullish, `dir == 1` is bearish.
  - `ta.swma(source, length)` and `ta.fisher(source, length)` require 2 arguments; `ta.vwma(source, length, volume)` requires 3.
- **Warmup sentinels and null volume:** `ta.ema`/`ta.sma`/`ta.rsi` return `null` during warmup in CLI vs `NaN` in `.mjs`; guard with `if (v == null || v != v) return;`. Bundled `XAUUSD_15m` parquet has `candle.volume = null`, so `ta.mfi`, `ta.obv`, and `ta.cum(candle.volume)` return `NaN` in both pipelines.
- **Conditional `ta.*` calls:** Always call stateful `ta.*` indicators unconditionally at the top of `event.onCandle` (above any `if` branch or warmup `return;`). `qsto.mjs` prints a `qs2mjs: WARNING` on conditional calls because the CLI replay-seeds indicators while `.mjs` `createStreamingTA` only updates when called.
- **CLI-only features:** `data.request()`, `ticks.*`, `event.onFill()`, and `risk.*` are not converted by `qsto.mjs`. `data.loadCandles()` feeds are ported, callback included (CSV feeds need an explicit `symbol:` and `resolution_type:`; only `{SYMBOL}_{TF}[_{YYYY-MM}].parquet` names infer them).
- **Output path for `qsto.mjs`:** `--output` must resolve inside a workspace providing `@quantscript/*` (such as `mybacktests/qs/`), otherwise `qsto.mjs` exits `1`.
- **Local CLI data adapters and short-window ratios:** Local CLI `run1` reads CSV/Parquet files only and exits `1` on online adapters like `demotrader.net` (pass `--adapter csv --file <path>` locally, or run in Playground). Annualised ratios (`Sharpe`, `Sortino`, `Calmar`) report `null` / `—` until the backtest covers at least 7 days.
- **Order and position helpers:**
  - `trade.closeAll(trade.positions())` and `trade.cancelAll(trade.orders())` require an array argument and return `{ success, ... }` in both CLI and `.mjs`.
  - Native `trailPoints` is internal to `SimEngine` (scaled by the symbol's point) and not exposed in `.qs` order helpers; implement trailing stops in `.qs` with `trade.modifyPosition({ positionId, stopLoss })`.
  - CLI `run1` supports repeatable `--input "<Title>=<value>"` overrides (unknown names exit `2`); for large multi-year grid sweeps, converted `.mjs` ports remain much faster.
- **Journal and shell safety:** Pass `--jsonl-trades` when you need per-month trade counts and fill analysis in `parse-results.mjs`. Never parse JSONL with PowerShell `ConvertFrom-Json` (it mutates ISO timestamps), never pipe a backtest through `Select-Object -First N` (kills the run mid-way), and do not create `.log` files.

## Skills

| Skill | Location | Purpose |
|---|---|---|
| Backtesting | `.claude/skills/backtest/SKILL.md` (canonical: `.agents/skills/backtest/SKILL.md`) | CLI `run1` and `.mjs` pipelines, flag reference, OHLC import, and journal parsing |
| Fetch OHLC Data | `.claude/skills/fetch-demotrader-ohlc/SKILL.md` (canonical: `.agents/skills/fetch-demotrader-ohlc/SKILL.md`) | Downloading DemoTrader `/ohlc` candles into `mybacktests/ohlc/` as dataset-conformant monthly parquet |
| Authoring & Parity | `.claude/skills/write-and-backtest-qs/SKILL.md` | Writing `.qs` strategies cleanly, Pine/MQL migration traps, and parameter sweeps |
| Platform Onboarding | `.claude/skills/onboard-deploy-monitor/SKILL.md` | End-user guide for deploying and monitoring strategies on `quantscript.com` with DemoTrader.net `PAPER` accounts |
