---
name: backtest
description: Run QuantScript (.qs) strategy backtests in the quantscript repo. Two equivalent pipelines — the QuantScript CLI interpreter (node packages/lang/dist/cli/index.js run1, executes the .qs directly) and the standalone .mjs port produced by mybacktests/tools/qsto.mjs. Use when asked to backtest a strategy, test a date range, compare cost models, or validate a strategy. All scheduling parameters (date range, data dir) are passed via CLI flags — never edit the .qs/.mjs for scheduling. Outputs a JSONL journal (the sole source of truth) plus a Markdown report via mybacktests/tools/parse-results.mjs.
---

# QuantScript Backtest

## What this repo is

A domain-specific language and backtest engine. Write strategies in QuantScript
(`.qs`, a JavaScript-compatible DSL) and run offline backtests against monthly
parquet candle data with a simulated broker (`SimEngine`/`SimBroker`). No
platform, no live trading — backtest engine only.

## Repo layout

| Path | Contents |
|---|---|
| `mybacktests/qs/` | Strategy sources (`.qs`) and their generated `.mjs` ports |
| `mybacktests/qs/runs/` | JSONL journals + `.md` reports (created on demand) |
| `mybacktests/ohlc/` | Monthly candle data `{SYMBOL}_{TF}_{YYYY-MM}.parquet` |
| `mybacktests/tools/` | `qsto.mjs` (converter), `parse-results.mjs` (report), `csv-to-parquet.mjs` |
| `packages/lang/dist/cli/index.js` | The QuantScript CLI (`run1` = backtest command) |

Data availability (as of writing): **15m parquet only** —
`XAUUSD_15m_YYYY-MM.parquet`, from 2020-05.
There is no 1m fill series and no CSV fallback in this repo, so `--fill-dir`
(`--fill-file`) is a no-op here.

Reference strategies: `mybacktests/qs/example-1-rsi-recovery.qs` (minimal
long-only RSI, frictionless broker — no fees/spread/swap) and
`mybacktests/qs/example-2-trend-follow.qs` (XAUUSD 15m EMA crossover,
`initial_capital: 10000`, 0.02 lots, spread 0.50, swap -30/-30 pts/day).

## Two ways to run a backtest

Both pipelines share the strategy body, broker cost model, data, and journal
format; results are in parity.

| | Option A — CLI interpreter | Option B — `.mjs` port |
|---|---|---|
| What runs | The `.qs` directly (SimEngine) | Standalone JS port (SimBroker) |
| Convert first? | No | Yes — `qsto.mjs` |
| Date window | `--from`/`--to` Unix **seconds** | `--from`/`--to` **YYYY-MM** strings |
| Data dir flag | `--file` / `--fill-file` | `--data-dir` / `--fill-dir` |
| Journal | Always written (`--journal-dir`) | Opt-in via `--jsonl` |
| Console | Discarded (`> $null`) | Human-readable report (or `--quiet`) |

**The JSONL journal is the sole persistent artifact and the ONLY source of
truth for results.** Always parse results from the journal with
`parse-results.mjs`; never parse console output.

## Workflow

1. Decide the date window (default **2020-05 → 2026-07**).
2. (Option B only) Convert `.qs` → `.mjs` with `qsto.mjs`.
3. Run the backtest, writing the JSONL journal.
4. Parse the journal with `parse-results.mjs` → `.md` report.
5. Report headline metrics + a **monthly equity & stats table**; treat Max
   Drawdown (mark-to-market) as a primary constraint alongside P&L.

## Step 1 — Date window

Both pipelines are **inclusive on both ends**: a bar is kept when
`from <= time <= to`.

- CLI interpreter: `--to` is the exact cutoff second and IS included.
  `--to 1782864000` (2026-07-01 00:00) includes that one July bar; use
  `--to 1782863999` to stop at the last June bar.
- `.mjs` port: `--to YYYY-MM` covers the ENTIRE named month — the end bound is
  the first second of the NEXT month (inclusive), so `--to 2026-07` covers all
  of July (end bound 2026-08-01 00:00 UTC, the same bound as CLI
  `--to 1785542400`).

- CLI interpreter: integer Unix seconds UTC:
  `node -e "console.log(Date.parse('2020-05-01T00:00:00Z')/1000, Date.parse('2026-08-01T00:00:00Z')/1000)"`
  → `1588291200 1785542400`
- `.mjs` port: `--from 2020-05 --to 2026-07` (YYYY-MM strings) — the same window.

## Step 2 — CLI interpreter (Option A)

`run1` is the backtest command; plain `run` is live mode only. Run from the
repo root:

```powershell
node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-2-trend-follow.qs `
  --file mybacktests/ohlc --fill-file mybacktests/ohlc `
  --symbol XAUUSD --timeframe 15m `
  --from 1588291200 --to 1785542400 `
  --snapshot-freq daily `
  --jsonl-trades `
  --journal-dir mybacktests/qs/runs `
  --journal-name example-2-trend-follow.jsonl `
  --quiet --summary-json > $null
```

`npm run backtest -- <same args>` is shorthand for
`node packages/lang/dist/cli/index.js run1`.

| Flag | Purpose |
|---|---|
| `run1` | Backtest command — `run` is live mode only |
| `--file` / `--fill-file <dir>` | OHLC data dir; auto-discovers `{SYMBOL}_{TF}_{YYYY-MM}.parquet` |
| `--symbol` / `--timeframe` | Select data prefix/segment (overrides script declaration) |
| `--from` / `--to` | Window as **integer Unix seconds** — `YYYY-MM-DD` strings are rejected with an error |
| `--snapshot-freq` | `daily` (default) or `monthly` account snapshots |
| `--jsonl-trades` | Journal detail tier (default: summary only) — includes trade/order/position events, which `parse-results.mjs` needs for monthly trade counts & Trade Fill Analysis (`--jsonl-full` = all events) |
| `--journal-dir` / `--journal-name` | Journal output (default dir: `.qs/runs`) |

stdout is discarded (`> $null`) — the journal is the source of truth.

## Step 3 — Convert with `qsto.mjs` (Option B)

Always re-convert before running; it is fast and deterministic:

```powershell
node mybacktests/tools/qsto.mjs mybacktests/qs/example-2-trend-follow.qs
# qs2mjs: Converting mybacktests/qs/example-2-trend-follow.qs...
#   Output: mybacktests/qs/example-2-trend-follow.mjs (637 lines)
qs2mjs: Done.
```

Usage: `node mybacktests/tools/qsto.mjs <input.qs> [--output <out.mjs>]
[--runs-dir <dir>]`. The port is written next to the input (override with
`--output`). Strategy `input.*` values become CLI flags on the port
(`--lotsize`, `--fastlen`, `--slowlen`, …).

## Step 4 — Run the `.mjs` port (Option B)

```powershell
node mybacktests/qs/example-2-trend-follow.mjs `
  --jsonl --jsonl-trades --runs-dir mybacktests/qs/runs `
  --from 2020-05 --to 2026-07
```

The port prints the full report to the console and, with `--jsonl`, writes the
journal. Relative `--runs-dir`/`--data-dir` resolve against the repo root
(found from the script's own location via the nearest `package.json`), never
the shell CWD; absolute paths are used as-is.

| Flag | Purpose |
|---|---|
| `--jsonl` | Write the JSONL journal (omit for console-only output) |
| `--jsonl-trades` | Journal detail tier (default: summary only) — adds trade/order/position events, same as the CLI flag (`--jsonl-full` = all events) |
| `--runs-dir <dir>` | Journal dir (default `mybacktests/qs/runs`) |
| `--from` / `--to` | Window as `YYYY-MM` (`--to` covers the whole named month) |
| `--data-dir <dir>` | OHLC data dir (default `mybacktests/ohlc`) |
| `--symbol` / `--timeframe` | Override strategy symbol / timeframe |
| `--lotsize <n>` etc. | Override strategy `input.*` defaults |
| `--journal-name <file>` | Journal filename (hash default baked at conversion) |
| `--quiet` | Suppress per-bar console output |

Journal filename format: `{strategy-name}_{6-char-hash}.jsonl`. Find the
latest: `Get-ChildItem mybacktests/qs/runs/*.jsonl | Sort-Object LastWriteTime -Descending | Select-Object -First 1`.

## Step 5 — Parse results (both pipelines)

```powershell
node mybacktests/tools/parse-results.mjs mybacktests/qs/runs/example-2-trend-follow.jsonl
```

Writes `<basename>.md` next to the journal containing: overall metrics (Net
P&L, Max DD, PF, WR, Sharpe/Sortino/Calmar), **monthly equity table** (End
Equity, Net P&L, Open P&L, Max DD%, Pos Size, Notional), the full run report
box, and analysis. Also accepts `--prefix <name>` and no-args (latest journal
in `mybacktests/qs/runs/`). An explicit journal path wins over `--runs-dir`.

The journal's default tier is summary-only (no `trade.filled` events), so
per-month trade counts and Trade Fill Analysis come out empty unless the run
passed `--jsonl-trades`.

**Positions still open at the end of the data are kept open, not force-closed**
(`endOfDataPolicy: "keep_open"`). Closed-trade metrics stay closed-only; floating
P&L, accrued swap, and entry fees already paid are reported separately (Open
P&L / Open positions in `run.summary`, `report.open`, and the report's
Open Positions table). Net P&L is realized (closed trades only); Final Equity
is mark-to-market total equity including floating P&L, reconciling as
`Final Equity = Capital + Net Profit + Open P&L + Open Swap − Open Entry Fees`
(parse-results residual ≈ 0).

**Always include the monthly equity & stats table in reports** (Month, Net
P&L, PF, WR%, Max DD%, Trades), aggregated from the daily `account.snapshot`
events — even a single-month run gets a one-row table. **Max Drawdown
(mark-to-market) is a primary optimization target**: a variant with +20% P&L
but double Max DD is not an improvement; report P&L/Max DD ratios.

## Bringing in more OHLC data

Fastest route (no API key): `node mybacktests/tools/fetch-ohlc.mjs --symbol
XAUUSD --timeframe 15m --from YYYY-MM --to YYYY-MM` downloads DemoTrader
candles straight into the dataset's exact parquet format — see the
`fetch-demotrader-ohlc` skill. The manual CSV route below is for other sources.

`mybacktests/ohlc/` ships only `XAUUSD_15m` (2020-05 onward). Any other
symbol/timeframe/month is added as monthly CSV and converted in place:

1. Write one CSV per calendar month named `{SYMBOL}_{TF}_{YYYY-MM}.csv` — the
   filename is the loader contract:

   ```csv
   # symbol: XAUUSD
   # timeframe: 5m
   # source: <where the bars came from>
   timestamp,open,high,low,close,volume
   1735689600,2624.10,2625.30,2623.80,2624.90,0
   ```

   `timestamp` is the bar open in **Unix seconds** (UTC); `#` metadata lines
   are optional and preserved in the parquet footer; `volume` may be 0.

2. Convert (writes `{SYMBOL}_{TF}_{YYYY-MM}.parquet` alongside each CSV):

   ```powershell
   node mybacktests/tools/csv-to-parquet.mjs mybacktests/ohlc
   ```

   `--dry-run` previews; `--remove-csv` deletes the CSVs after conversion.

Bars can come from any source matching that layout. One source that needs no
API key is the DemoTrader candle host `https://candles.demotrader.net`:

- `/ohlc?symbol=XAUUSD&timeframe=5m&from=<sec>&to=<sec>&limit=5000` — confirmed
  bars in `values[]`, `t` in **Unix seconds**; `limit` caps at 5000. Long
  windows are span-limited: page backward (shift `to` to just before the
  previous page's window start) until wall-clock coverage is complete —
  weekend/session gaps consume slots without producing bars, so terminate on
  coverage, never on row count.
- `/ohlc-legacy?symbol=XAUUSD&resolution=5m&from=<sec>&to=<sec>` — `data[]`,
  `t` in **milliseconds**. Ranges over the server bar cap return the TAIL of
  the range (walk backward with `to = earliest - 1`), and an empty `data`
  carrying rescodes `BARS_INCOMPLETE_TRY_AGAIN_LATER` means "warming, retry" —
  not "no data".

## Key journal fields

- `run.summary` → `data`: `netPnl`, `maxDrawdownOpen` (always report this
  one), `totalTrades`, `winRate`, `profitFactor`, `finalEquity`, `activity`,
  `barCount`
- `run.manifest` → `data`: `strategyFile` (source `.qs` path), `portFile`
  (`.mjs` runs; `null` for CLI runs), `scriptName`, `symbol`, `timeframe`,
  `broker` (spread/perLotFee/capital/swapLong/swapShort/swapMode/candlePrice)
- `account.snapshot` → `data`: `time` (Unix seconds — derive date with
  `new Date(t * 1000).toISOString()`), `equity`, `cash`, `openPnl`,
  `netProfit`, `drawdown`, `positionSize`, `notional` — one per trading day
  with `--snapshot-freq daily`
- `console.journal` → strategy-authored notes (`message`, `tags`)

## PowerShell traps (all hit in practice)

- **NEVER parse journals with PowerShell.** `ConvertFrom-Json` silently
  coerces ISO 8601 strings to `[System.DateTime]`, breaking `.Substring()`.
  Always use the `.mjs` parser.
- NEVER pipe a run through `Select-Object -First N` — it terminates the
  pipeline and **kills the backtest mid-run**.
- Do NOT create `.log` files — the journal is the persistent artifact.
- Run backtests synchronously; even multi-year runs complete in seconds.

## Sanity commands

```powershell
node -e "import('@quantscript/sim-broker').then(m => console.log('sim-broker OK:', Object.keys(m).join(', ')))"
npx vitest run --root packages/sim-broker
npx vitest run --root packages/lang
```
