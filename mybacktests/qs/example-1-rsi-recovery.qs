// ─────────────────────────────────────────────────────────────────────────────
// Example 1 — RSI Recovery (XAUUSD 15m, long only, frictionless broker)
// ─────────────────────────────────────────────────────────────────────────────
//
// The smallest complete QuantScript strategy: one indicator, one entry, one exit.
// Start here. Example 2 (example-2-trend-follow.qs) adds direction flips, user
// inputs, chart plots and a realistic cost model (fees, spread, swap).
//
// ENTRY    RSI(14) crosses UP through 30 (recovery from oversold) → buy, but
//          only when flat. One position at a time — no pyramiding.
// EXIT     RSI(14) crosses UP through 50 (midline) → close the position.
//          A single bar that jumps through BOTH levels counts as an exit-level
//          bar: no entry is taken (price already ran past the exit zone).
// WARMUP   RSI needs rsiLen bars before it produces a value. Until then we
//          reset the previous-bar memory and do nothing.
//
// BROKER   Plain sim broker: no fees, no spread, no swap (all default to 0).
//          Fills happen at the candle close. This isolates the signal logic —
//          costs are introduced and explained in example 2.
//
// STRUCTURE   1. RECONCILE — what do we currently hold? (broker is the source of truth)
//             2. SIGNALS   — compute entry/exit flags; no orders here
//             3. EXECUTION — act on the flags, at most one action per bar
//
// Run from the repository root:
//   node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-1-rsi-recovery.qs \
//     --file mybacktests/ohlc --symbol XAUUSD --timeframe 15m \
//     --from 1735689600 --to 1743465600 --journal-dir mybacktests/qs/runs
// Or convert to a standalone port first:
//   node mybacktests/tools/qsto.mjs mybacktests/qs/example-1-rsi-recovery.qs
//   node mybacktests/qs/example-1-rsi-recovery.mjs --from 2025-01 --to 2025-03 --jsonl
// ─────────────────────────────────────────────────────────────────────────────

mode({ type: "backtest", name: "Example 1 - RSI Recovery" });

// Frictionless sim broker: with no cost settings, spread/fees/swap are all 0.
broker({ adapter: "sim", config: { initial_capital: 10000 } });

candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });

// ── Parameters ───────────────────────────────────────────────────────────────
const sym      = "XAUUSD";
const rsiLen   = 14;    // RSI lookback period
const rsiEntry = 30;    // oversold level: entry on the cross back up through it
const rsiExit  = 50;    // midline level: exit on the cross up through it
const lotSize  = 0.02;

// ── Ownership ────────────────────────────────────────────────────────────────
// Position comments are prefixed with this tag; introspection filters on the
// prefix so the strategy only ever manages its own trades.
const posTag = "EX1";

// ── Signal memory (previous bar's RSI; -1 = not warmed up yet) ───────────────
let prevRsi = -1;

// ── Main Candle Loop ─────────────────────────────────────────────────────────
event.onCandle((candle) => {
  let rsi = ta.rsi(candle.close, rsiLen);

  // WARMUP: no RSI value yet — reset memory so the first real value never
  // looks like a "cross" from a stale number.
  if (rsi == null || isNaN(rsi)) {
    prevRsi = -1;
    return;
  }

  // ── 1. RECONCILE — read what we hold from the broker ──────────────────────
  let positions = strategy.positions({ tag: posTag });
  let holding = positions.length > 0;

  // ── 2. SIGNALS — pure flags, no orders in this section ────────────────────
  let crossedEntry = prevRsi >= 0 && prevRsi <= rsiEntry && rsi > rsiEntry;
  let crossedExit  = prevRsi >= 0 && prevRsi <= rsiExit  && rsi > rsiExit;
  prevRsi = rsi;

  let exitSignal  = holding && crossedExit;
  let entrySignal = !holding && crossedEntry && !crossedExit;

  // ── 3. EXECUTION — at most one action per bar ─────────────────────────────
  if (exitSignal) {
    trade.closeAll(positions, { reason: "RSI crossed above " + rsiExit, tags: ["ex1", "exit"] });
    console.log("[bar " + candleIndex + "] CLOSE @ " + candle.close.toFixed(2) + " (RSI=" + rsi.toFixed(1) + ")");
    return;
  }

  if (entrySignal) {
    let result = trade.buy({
      symbol: sym,
      size: { lots: lotSize },
      comment: posTag + "_BUY",
      reason: "RSI recovered above " + rsiEntry,
      context: { rsi: rsi, close: candle.close },
      tags: ["ex1", "entry"]
    });
    if (result.success) {
      console.log("[bar " + candleIndex + "] BUY " + lotSize.toFixed(2) + " lots @ " + candle.close.toFixed(2) + " (RSI=" + rsi.toFixed(1) + ")");
    } else if (result.error.code != "HISTORICAL_BAR") {
      console.log("[bar " + candleIndex + "] BUY rejected: " + result.error.code + " — " + result.error.message);
    }
  }
});