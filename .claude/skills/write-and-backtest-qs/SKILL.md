---
name: write-and-backtest-qs
description: Author, debug, and backtest QuantScript (.qs) strategies and fast .mjs parameter sweeps in the quantscript repo. Covers verified indicator signatures (Pine/MQL migration traps), parquet/CSV data loading, inclusive date-window alignment, CLI run1 vs qsto.mjs parity rules, known transpiler limits, and reading JSONL journal results via parse-results.mjs. Use whenever writing a new .qs strategy, porting from Pine Script/MQL/Python, running parameter sweeps with qsto.mjs, or debugging discrepancies between CLI and .mjs runs.
---

# Write & Backtest QuantScript (`.qs`) Strategies

Companion to `.agents/skills/backtest/SKILL.md` (and `.claude/skills/backtest/SKILL.md`), focused on writing `.qs` strategies cleanly on the first try and maintaining exact CLI `run1` vs `.mjs` parity.

## 1. Canonical `.qs` Strategy Skeleton

This template runs in CLI `run1`, converts cleanly with `mybacktests/tools/qsto.mjs`, and works in the browser Playground (by setting `adapter: "demotrader.net"` with `bars: 500`):

```js
mode({ type: "backtest", name: "EMA Cross Example" });

broker({
  adapter: "sim",
  config: {
    initial_capital: 10000,
    execution_strategy: "bar-match-hedging",
    fee_model: "per-lot",
    per_lot_fee: 4,
    spread: 0.50,
    candle_price: "mid",
    swap_long: -30,
    swap_short: -30,
    swap_mode: "points"
  }
});

candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });

// Inputs can be overridden in CLI run1 via --input "Fast EMA=12"
// and become lowercase flags on qsto.mjs ports (--fastlen, --slowlen, --lotsize)
const fastLen = input.int(9, "Fast EMA", 2, 100);
const slowLen = input.int(21, "Slow EMA", 5, 200);
const lotSize = input.float(0.05, "Lot Size", 0.01, 2.0);

let prevFast = NaN;
let prevSlow = NaN;

event.onCandle((candle) => {
  // Call stateful ta.* unconditionally at the top of onCandle for CLI = .mjs parity
  let c = candle.close;
  let f = ta.ema(c, fastLen);
  let s = ta.ema(c, slowLen);

  // Guard both null (CLI warmup) and NaN (.mjs StreamingTA warmup)
  if (f == null || f != f || s == null || s != s) return;
  if (prevFast != prevFast) { prevFast = f; prevSlow = s; return; }

  let bull = prevFast <= prevSlow && f > s;
  let bear = prevFast >= prevSlow && f < s;
  prevFast = f;
  prevSlow = s;

  let pos = trade.positions();
  if (bull) {
    if (pos.length > 0 && pos[0].side == "sell") trade.closeAll(pos);
    if (pos.length == 0 || pos[0].side == "sell") {
      trade.buy({ symbol: "XAUUSD", size: { lots: lotSize } });
    }
  } else if (bear) {
    if (pos.length > 0 && pos[0].side == "buy") trade.closeAll(pos);
    if (pos.length == 0 || pos[0].side == "buy") {
      trade.sell({ symbol: "XAUUSD", size: { lots: lotSize } });
    }
  }
});
```

## 2. Indicator & Language Traps

### A. Indicator Signatures & Return Tuple Orders

| Function | Signature & Return Order | Common Trap |
|---|---|---|
| `ta.kc` | `ta.kc(high, low, close, length, mult?)` -> **`[lower, middle, upper]`** | Requires **5 args** (`high, low, close` first). Old 3-arg calls return `[null, null, null]`. |
| `ta.bbands` | `ta.bbands(source, length, mult?)` -> **`[lower, middle, upper]`** | **Opposite of Pine Script**, which returns `[middle, upper, lower]`. Destructuring `[mid, upper, lower]` silently swaps bands. |
| `ta.supertrend` | `ta.supertrend(factor, length, high, low, close)` -> `[value, dir]` | `factor, length` come first. `dir == -1` is bullish (uptrend), `dir == 1` is bearish (downtrend). |
| `ta.swma` | `ta.swma(source, length)` | Requires **2 args** (Pine uses 1 arg). Omitting `length` fails in CLI. |
| `ta.fisher` | `ta.fisher(source, length)` | Requires **2 args** (`source, length`), not `(high, low, length)`. |
| `ta.vwma` | `ta.vwma(source, length, volume)` | Takes explicit `volume` 3rd arg. Bundled `XAUUSD_15m` parquet has `candle.volume = null`. |
| `ta.mfi` / `ta.obv` / `ta.cum` | `ta.mfi(h, l, c, vol, len)`, `ta.obv(c, vol)`, `ta.cum(src)` | Return `NaN` when `volume` is `null` (consistent across CLI and `.mjs`). |
| `ta.macd` | `ta.macd(source, fast, slow, signal)` -> `[macd, signal, histogram]` | Same order as Pine. |
| `ta.adx` / `ta.dmi` | `ta.adx(h, l, c, len)` -> `[adx, +di, -di]`; `ta.dmi(h, l, c, len)` -> `[+di, -di]` | Pass `high, low, close` explicitly. |

### B. Warmup Sentinels (`null` vs `NaN`)
- `ta.pivothigh` and `ta.pivotlow` return `null` during warmup and on non-pivot bars in both CLI and `.mjs`.
- Other indicators (`ta.ema`, `ta.sma`, `ta.rsi`, etc.) return `null` during warmup in CLI vs `NaN` in `.mjs`.
- Guard warmup values with `if (v == null || v != v) return;` so both pipelines behave identically.

### C. Higher-Timeframe (HTF) Indicators
- **Avoid forward-fill distortion:** Calling `ta.ema(h1.close, 20)` inside a 15m `event.onCandle` updates the EMA 4x per hour on repeated values.
- **Compute HTF indicators inside the feed callback:** `data.loadCandles(...)` declarations are ported by `qsto.mjs`, callback included; the callback runs once per closed secondary bar with its own streaming TA instance, and values align onto the primary timeline with the interpreter's visibility rule.
- **CSV feed requirement:** Declare `symbol:` and `resolution_type:` explicitly (the parser also accepts `resolution` as a synonym); only `{SYMBOL}_{TF}[_{YYYY-MM}].parquet` names can infer them.

### D. Trailing Stops
- Native `trailPoints` is internal to `SimEngine` (scaled by the symbol's point) and not exposed in `.qs` order helpers.
- Track the position peak/trough per bar and update the stop explicitly via `trade.modifyPosition({ positionId: pos.id, stopLoss: newStop })`, moving only in the favorable direction and respecting broker stop distance.

### E. Order & Position API Rules
- `trade.closeAll(trade.positions())` and `trade.cancelAll(trade.orders())` require an array argument and return `{ success, closed, closeFailed }` / `{ success, cancelled, cancelFailed }` in both CLI and `.mjs`.
- For partial close, pass a positive `qty > 0` to `trade.closePosition({ positionId, qty })`; omit `qty` to close the full position (`qty <= 0` returns `{ success: false, error: { code: "INVALID_PARAM", ... } }`).
- `trade.contractSize()` and `trade.symbolInfo()` resolve the strategy's default symbol automatically when called with no argument (or accept an explicit symbol such as `trade.contractSize("EURUSD")`).

## 3. Data Loading & Inclusive Date Windows

- **Bundled repo data:** `mybacktests/ohlc/XAUUSD_15m_YYYY-MM.parquet` (`2020-05` onward, 15m only, `candle.volume = null`).
- **Local CLI reads files only:** Scripts declaring `adapter: "demotrader.net"` exit `1` in local CLI `run1`; pass `--adapter csv --file <path>` (or `--file mybacktests/ohlc` for parquet) locally, or run in the Playground.
- **7-day ratio floor:** Annualised ratios (`Sharpe`, `Sortino`, `Calmar`) report `null` / `—` until the backtest covers at least 7 days.
- **Adding symbols/months:** Place monthly CSVs named `{SYMBOL}_{TF}_{YYYY-MM}.csv` in `mybacktests/ohlc/` and run `node mybacktests/tools/csv-to-parquet.mjs mybacktests/ohlc` (see `.agents/skills/backtest/SKILL.md` for the CSV schema and DemoTrader candle host).
- **Inclusive bounds on both ends (`from <= time <= to`):**
  - CLI `run1` requires **integer Unix seconds UTC** (ISO strings exit with code `2`). Subtract `1` second to exclude the next month's `00:00` bar (e.g. `--from 1785542400 --to 1788220799` for August 2026 only).
  - `.mjs` ports take `YYYY-MM` strings where `--to YYYY-MM` covers the entire named month up to the first second of the next month inclusive (so `--from 2026-08 --to 2026-08` matches CLI `--from 1785542400 --to 1788220800`).

## 4. Running Backtests, Sweeps (`qsto.mjs`) & Reading Results

### Step 1: Run directly with CLI `run1` (Ground Truth)
```bash
node packages/lang/dist/cli/index.js run1 mybacktests/qs/my-strat.qs \
  --file mybacktests/ohlc --symbol XAUUSD --timeframe 15m \
  --from 1785542400 --to 1788220800 \
  --input "Fast EMA=10" --input "Slow EMA=40" \
  --snapshot-freq daily --jsonl-trades \
  --journal-dir mybacktests/qs/runs \
  --journal-name my-strat_cli.jsonl --quiet --summary-json
```
- Repeatable `--input "<Title>=<value>"` matches by input title or registered ID and coerces to the declared type; unknown input names exit `2` and list available inputs.

### Step 2: Convert to `.mjs` for Fast Multi-Year Sweeps
```bash
node mybacktests/tools/qsto.mjs mybacktests/qs/my-strat.qs
node mybacktests/qs/my-strat.mjs \
  --data-dir mybacktests/ohlc --from 2026-08 --to 2026-08 \
  --fastlen 10 --slowlen 40 --jsonl --jsonl-trades \
  --runs-dir mybacktests/qs/runs
```
- Use CLI `run1 --input ...` for quick native sweeps, or converted `.mjs` ports (`--fastlen`, `--slowlen`, etc.) for large multi-year grids, then verify top 1 to 3 candidates on CLI `run1` with matching timestamps.

### Step 3: Parse Results from JSONL
```bash
node mybacktests/tools/parse-results.mjs mybacktests/qs/runs/my-strat_cli.jsonl
```
- Always parse from the JSONL journal, never console text or PowerShell `ConvertFrom-Json`. Never pipe a backtest run into `Select-Object -First N`.

## 5. `qsto.mjs` Compatibility Rules

1. **CLI-only features:** `data.request()`, `ticks.*`, `event.onFill()`, and `risk.*` are rejected by `qsto.mjs`. `data.loadCandles()` feeds are ported (CSV feeds need explicit `symbol:` and `resolution_type:`). Comments and strings are masked before checking, so mentioning them in comments is safe.
2. **Unconditional `ta.*` calls:** Call stateful `ta.*` indicators at the top of `event.onCandle` before any `if` branch, ternary, loop, or early `return;`. `qsto.mjs` emits a `qs2mjs: WARNING` when a stateful `ta.*` call may be skipped on some bars.
3. **Workspace `--output` path:** `--output` must point inside a workspace that provides `@quantscript/*` (such as `mybacktests/qs/`), otherwise `qsto.mjs` refuses conversion with exit code `1` and writes no file.
4. **Supported `broker()` options:** `per-lot`, `percent`, and `maker-taker` fee models, `slippage`, `leverage`, `swap_rates`, `swap_3day`, and `execution_strategy` (`bar-match-hedging` / `bar-match-netting`) are all wired in `qsto.mjs`.

## 6. Parity Sign-Off Checklist

- [ ] CLI `run1` and `.mjs` processed the exact same `barCount` (`run.summary`).
- [ ] `Total Trades`, `Net Profit`, `Final Equity`, `Max Drawdown (open)`, `Total Commission`, and `Total Swap` match to `$0.01` on at least 1 to 3 parameter sets.
- [ ] `qsto.mjs` converted with zero `qs2mjs: WARNING` lines (or conditional indicators were hoisted to top of `event.onCandle`).
- [ ] All reported numbers come from saved `.jsonl` / `parse-results.mjs` outputs.
