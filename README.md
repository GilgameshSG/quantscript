# QuantScript — Open-Source Trading SDK

A domain-specific language, backtesting engine, and simulated broker for quantitative trading. Write strategies in QuantScript (`.qs`), a JavaScript-compatible DSL, run offline backtests against parquet or CSV candle data, and deploy live to real brokers.

This open-source repository contains the core QuantScript SDK — the language interpreter, technical indicator library, data adapters, simulated broker, and run journal.

QuantScript is owned and developed by **Gilgamesh Pte. Ltd.**, a company incorporated in Singapore.

- Official website & language reference: <https://www.quantscript.org>
- QuantScript Platform: <https://www.quantscript.com>


## Quick start

```bash
npm install @quantscript/lang
```

Or clone the repo:

```bash
git clone https://github.com/GilgameshSG/quantscript.git
cd quantscript
npm install
npm run build
npm test
```


## Using QuantScript with Agentic IDE

QuantScript has been designed from the ground up for agentic workflows. For the best development experience, we recommend using QuantScript with your preferred agentic IDE.


## Packages

| Package | Role |
|---|---|
| `@quantscript/lang` | QuantScript language core — lexer, parser, interpreter, and backtest engine (CLI: `quantscript run1`) |
| `@quantscript/ta` | Technical analysis library — `sma`, `ema`, `rsi`, `atr`, `adx`, `supertrend`, and more |
| `@quantscript/data` | Candle adapters — parquet and CSV loading with symbol defaults |
| `@quantscript/sim-broker` | Simulated broker — `SimEngine`/`SimBroker` with bar-match-hedging execution and fee models |
| `@quantscript/journal` | Structured run journal — JSONL event logging for backtests and live runs |
| `@quantscript/analytics` | Trading performance analytics — equity curve, risk metrics, benchmark comparison |

## Requirements

- Node.js >= 22 (see `.nvmrc`)

## Install, build, test

```bash
npm install
npm run build      # builds packages in dependency order (data → journal → analytics → ta → sim-broker → lang)
npm test           # runs the vitest suite for every package
```

## Running a backtest

The `quantscript` CLI is provided by `@quantscript/lang`. After a build:

```bash
node packages/lang/dist/cli/index.js run1 path/to/strategy.qs --file path/to/data-dir
```

Candle data is declared inside the strategy:

```
candles({ adapter: "parquet", symbol: "XAUUSD", resolution: "15m" });
```

and the CLI points at a directory of chunked monthly files named `{SYMBOL}_{TIMEFRAME}_{YYYY-MM}.parquet` (or `.csv`). See `mybacktests/qs/example-1-rsi-recovery.qs` for a minimal end-to-end strategy.

## Labs (browser workbench)

`apps/labs` is a Vite + React app for charting indicators and running one-shot
backtests in the browser, built on the same `@quantscript/labs-ui` workbench as
the hosted platform. It ships no broker feeds — the open-source build reads the
repo's own candle data and your local files.

```bash
npm install
npm run build      # packages must be built first; the app consumes their dist/
npm run dev:labs   # → http://localhost:5173/labs/ (the root redirects there)
```

On a first visit Labs loads every `mybacktests/ohlc/XAUUSD_15m_*.parquet` file
as the **Repo sample (XAUUSD 15m)** source, puts a small trend-follow strategy
in the editor and runs it — the workbench opens with a chart, a console and a
backtest report instead of an empty pane. The **Window** control and drag-panning
pick any period out of that history.

For your own data, switch **Source** to **Local CSV/Parquet** and use **Load
file…**; pick several files at once (e.g. monthly chunks) to merge them into one
series. Name a file `{SYMBOL}_{TIMEFRAME}[_YYYY-MM].csv|.parquet` (or embed
`# symbol:` / `# timeframe:` comment headers in CSV) so the instrument metadata
resolves. Open your own `.qs` strategy with **File → Open File…**, or press
**Run1**; strategy runs fill the report pane with a Backtest Summary.

A script's `candles()` declaration pins symbol / timeframe: the chart follows
it and those controls lock, while the toolbar's **Bars** selector and panning
set the backtest window. The loaded candles must match the declaration — a
mismatch is refused with a clear error, and a source that cannot serve the
declared instrument fails loudly with the toolbar back on what is charted.
Without a `candles()` declaration the toolbar picks the instrument.

The bottom-right pane is an accordion: **Parameters** (the script's `input.*`
form), **Sim Broker** (capital, spread, slippage, candle price, leverage,
fees), and **Console**. A `broker()` declaration seeds the Sim Broker form on
first load; your edits take precedence from then on. Every run executes on
the simulated broker — never a live account.

`npm run build --workspace=apps/labs` produces a static bundle in
`apps/labs/dist/` served under `/labs/`; `npm run preview --workspace=apps/labs`
serves it at `http://localhost:4173/labs/` (the root redirects there).

## Example strategy

```javascript
mode({ type: "backtest", script_name: "BasicMeanReversion" });
broker({ adapter: "sim", config: { initial_capital: 100000, spread: 25, candle_price: "mid" } });
candles({ adapter: "parquet", symbol: "XAUUSD", resolution: "15m" });

const sym = "XAUUSD";

event.onCandle((candle) => {
  let close = candle.close;
  let rsi = ta.rsi(close, 14);
  if (rsi < 30) { trade.buy({ symbol: sym, size: { lots: 0.1 }, reason: "oversold" }); }
  if (rsi > 70) { trade.sell({ symbol: sym, size: { lots: 0.1 }, reason: "overbought" }); }
});
```

## Getting OHLC data

The repo ships a ready-to-use dataset: **XAUUSD 15m candles from 2020-05
onward**, as monthly `XAUUSD_15m_YYYY-MM.parquet` chunks in `mybacktests/ohlc/`.
The examples run against it out of the box.

### Ask your AI agent

The easiest way to get more data is to ask your AI coding agent — the repo
ships a skill (`.agents/skills/fetch-demotrader-ohlc/`) that teaches it the
download tool, the file format and the API. For example:

```text
Fetch EURUSD 1h candles for 2025 into mybacktests/ohlc
Extend the XAUUSD 15m data through last month
Add BTCUSD 15m data for 2026 so I can test my strategy on crypto
```

The agent downloads from the free DemoTrader candle host (no API key) and
writes parquet files that match the shipped dataset exactly.

**Available symbols** (46 at time of writing):

| Asset class | Examples |
|---|---|
| Forex | `EURUSD`, `GBPUSD`, `USDJPY`, `AUDUSD`, `USDCAD`, ... |
| Metals & energy | `XAUUSD` (gold), `XAGUSD` (silver), `USOIL`, `UKOIL` |
| Crypto | `BTCUSD`, `ETHUSD`, `SOLUSD`, `XRPUSD`, `DOGEUSD`, ... |
| Indices | `US500`, `NDX100`, `WS30`, `JP225`, `FTSE100`, ... |
| US stocks | `AAPL`, `TSLA`, `NVDA`, `AMZN`, `META`, ... |

Full live list: [`GET /symbols`](https://candles.demotrader.net/symbols) ·
API reference: [candles.demotrader.net/docs](https://candles.demotrader.net/docs)

### Manual download (no agent needed)

```bash
node mybacktests/tools/fetch-ohlc.mjs --symbol XAUUSD --timeframe 15m --from 2026-09 --to 2026-11
```

Months are `YYYY-MM`, inclusive; existing months are skipped unless `--force`.
Timeframes are case-sensitive (`1m` = minute, `1M` = month). The current month
is partial while it runs — re-run with `--force` after month end. Full flag
reference: the fetch skill above.

### Bring your own CSV

Name each file `{SYMBOL}_{TF}_{YYYY-MM}.csv` (the filename is the loader
contract), one file per calendar month:

```csv
timestamp,open,high,low,close,volume
1735689600,2624.10,2625.30,2623.80,2624.90,0
```

`timestamp` is the bar open in Unix seconds (UTC); `volume` may be 0. Convert
in place:

```bash
node mybacktests/tools/csv-to-parquet.mjs mybacktests/ohlc
```

## Running the example strategies

The repo ships two teaching strategies in `mybacktests/qs/`, meant to be read
in order:

- **`example-1-rsi-recovery.qs`** — the smallest complete strategy: long-only
  RSI(14) recovery entry, midline exit, and a frictionless sim broker (no fees,
  spread or swap). Start here.
- **`example-2-trend-follow.qs`** — XAUUSD 15m EMA crossover trading both
  directions with position flips, user inputs (`input.*`), chart plots, and a
  full cost model: `initial_capital: 10000`, 0.02-lot positions, $1/lot
  commission, 0.50 spread, and a -30 pt/day swap charge on both sides.

Both follow the same structure: RECONCILE (read positions from the broker) →
SIGNALS (compute flags, no orders) → EXECUTION (act on the flags).

OHLC data lives in `mybacktests/ohlc/` — see "Getting OHLC data" above for the
bundled dataset, downloading more, and importing your own CSVs.

The commands below run example 2. There are two equivalent ways to backtest
it. Both produce the same ASCII report and write a JSONL journal into
`mybacktests/qs/runs/` — the journal is the persistent results artifact.

### Option A — QuantScript CLI interpreter (runs the `.qs` directly)

The `quantscript` CLI (from `@quantscript/lang`) executes the `.qs` file as-is.
Data paths, symbol, timeframe, and the date window are passed as flags — the
`.qs` file is never edited for scheduling.

The window is given as **integer Unix seconds** (UTC) and is **inclusive on
both ends** — a bar is kept when `from <= time <= to`, so `--to` is the exact
cutoff second and a bar opening at that instant is kept. The bundled data runs
from 2020-05-01 to the last bar of July 2026; `--to 1785542400` (2026-08-01
00:00 UTC) is the inclusive bound that covers it:

```powershell
# Compute the timestamps (or just use the literals below):
# node -e "console.log(Date.parse('2020-05-01T00:00:00Z')/1000, Date.parse('2026-08-01T00:00:00Z')/1000)"
# → 1588291200 1785542400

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

`npm run backtest -- <same args>` is a shorthand for the
`node packages/lang/dist/cli/index.js run1` prefix.

| Flag | Purpose |
|---|---|
| `run1` | Backtest command — plain `run` is live mode only |
| `--file <dir>` / `--fill-file <dir>` | OHLC data dir; auto-discovers `{SYMBOL}_{TF}_{YYYY-MM}.parquet` chunks |
| `--symbol` / `--timeframe` | Select the data file prefix / segment (overrides the script declaration) |
| `--from` / `--to` | Window as **integer Unix seconds** — `YYYY-MM-DD` strings are rejected with an error |
| `--snapshot-freq` | `daily` (default) or `monthly` account snapshots |
| `--jsonl-trades` | Journal detail tier (default: summary only) — includes trade/order/position events, which `parse-results.mjs` needs for monthly trade counts (`--jsonl-full` = all events) |
| `--journal-dir` / `--journal-name` | JSONL journal output (default dir: `.qs/runs`) |

stdout is discarded — the journal is the single source of truth (see
"Reading results" below).

### Option B — `qsto.mjs` converter + standalone `.mjs` port

`qsto.mjs` transpiles the `.qs` strategy into a standalone Node script built on
the same `@quantscript/*` packages:

```powershell
node mybacktests/tools/qsto.mjs mybacktests/qs/example-2-trend-follow.qs
# qs2mjs: Converting mybacktests/qs/example-2-trend-follow.qs...
#   Output: mybacktests/qs/example-2-trend-follow.mjs (637 lines)
```

Usage: `node qsto.mjs <input.qs> [--output <output.mjs>] [--runs-dir <dir>]`.
The port is written next to the input (override with `--output`).

Then run the port. Note it takes the window as **`YYYY-MM` strings** — not Unix
seconds — and prints the full report to the console:

```powershell
node mybacktests/qs/example-2-trend-follow.mjs `
  --jsonl --jsonl-trades --runs-dir mybacktests/qs/runs `
  --from 2020-05 --to 2026-07
```

```
Period: 2020-05-01 → 2026-07-31 (143773 bars)
Net Profit: 326.74 (3.27%)
Total Trades: 859
...
Minimum Balance: 8359.94
Total Swap: -1412.40 (negative = charged, positive = credited)
```

| Flag | Purpose |
|---|---|
| `--jsonl` | Write the JSONL journal (omit for console-only output); `--jsonl-trades` adds the trade/order/position events `parse-results.mjs` needs |
| `--runs-dir <dir>` | Journal output dir (default `mybacktests/qs/runs`) |
| `--from` / `--to` | Window as `YYYY-MM` — `--to` covers the whole named month (e.g. `--from 2020-05 --to 2026-07` runs through all of July) |
| `--data-dir <dir>` | OHLC data dir (default `mybacktests/ohlc`) |
| `--symbol` / `--timeframe` | Override the strategy symbol / timeframe |
| `--lotsize <n>` | Override the "Position Lots" input (default 0.02) |
| `--fastlen` / `--slowlen` | Override the MA-length inputs |
| `--journal-name <file>` | Journal filename (defaults to a generated hash name) |
| `--quiet` | Suppress the console report |

### Reading results (both workflows)

Both workflows emit the same JSONL journal. Parse it with the general-purpose
parser to produce a Markdown report (metrics + monthly equity table) written
next to the journal:

```powershell
node mybacktests/tools/parse-results.mjs mybacktests/qs/runs/example-2-trend-follow.jsonl
```

Run it with no arguments to target the latest journal in
`mybacktests/qs/runs/`, or `--prefix <name>` to match by strategy name.

## Contributing

Bug reports, feedback and feature suggestions are welcome through GitHub Issues. QuantScript is currently not accepting external pull requests.

## License

Apache-2.0 — see [LICENSE](LICENSE). Copyright 2025-2026 Gilgamesh Pte. Ltd. See [NOTICE](NOTICE).
