// ─────────────────────────────────────────────────────────────────────────────
// Example 2 — Trend Follow (XAUUSD 15m EMA crossover, both directions, full costs)
// ─────────────────────────────────────────────────────────────────────────────
//
// Builds on example 1 (example-1-rsi-recovery.qs). New here: user inputs
// (input.*), chart plots, trading BOTH directions with position flips, order
// result handling, and a realistic broker cost model.
//
// SIGNAL   Fast EMA crosses ABOVE slow EMA → buy.  Crosses BELOW → sell.
// FLIP     Signal direction changes while holding → close the old position
//          FIRST, then open the new one.
// HOLD     Signal direction unchanged while holding → do nothing (no churn).
//
// COST MODEL — the sim broker simulates real trading friction. Each knob:
//   execution_strategy "bar-match-hedging": market orders fill at the signal
//     bar's close; long and short positions may coexist (hedging account).
//   fee_model "per-lot" + per_lot_fee: commission of $1 per lot, charged on
//     EACH side — opening and closing a 0.02-lot trade costs 2 × $0.02.
//   spread: fixed bid/ask spread in price units ($0.50 on gold). With
//     candle_price "mid" the candle is the mid price: buys fill at
//     close + spread/2, sells at close − spread/2.
//   swap_long / swap_short: overnight financing in points per lot per day,
//     charged for every day a position is held. Negative = you pay.
//   candle_price "mid": how candles map to bid/ask (see spread above).
// Run example 1's frictionless broker against the same signals to see how
// much costs matter — this strategy's gross edge is thin.
//
// STRUCTURE   1. RECONCILE — what do we currently hold? (broker is the source of truth)
//             2. SIGNALS   — compute the crossover flag; no orders here
//             3. EXECUTION — hold / flip / open, at most one action per bar
//
// Run from the repository root:
//   node mybacktests/tools/qsto.mjs mybacktests/qs/example-2-trend-follow.qs
//   node mybacktests/qs/example-2-trend-follow.mjs --from 2025-01 --to 2025-03 --jsonl
// ─────────────────────────────────────────────────────────────────────────────

mode({ type: "backtest", name: "Example 2 - Trend Follow" });

broker({ adapter: "sim", config: {
  initial_capital: 10000,
  execution_strategy: "bar-match-hedging",
  fee_model: "per-lot",
  per_lot_fee: 1,
  spread: 0.50,
  swap_long: -30,
  swap_short: -30,
  candle_price: "mid"
} });

candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });

// ── Symbol ───────────────────────────────────────────────────────────────────
const sym = "XAUUSD";

// ── User inputs (overridable from the CLI on the generated .mjs port) ───────
const fastLen = input.int(50, "Fast MA Length");
const slowLen = input.int(200, "Slow MA Length");
const lotSize = input.float(0.02, "Position Lots");

// ── Ownership ────────────────────────────────────────────────────────────────
// Position comments are prefixed with this tag; introspection filters on the
// prefix so the strategy only ever manages its own trades.
const posTag = "EX2";

// ── Crossover memory (previous bar's MA values) ─────────────────────────────
let prevFast = 0;
let prevSlow = 0;

// ── Main Candle Loop ─────────────────────────────────────────────────────────
event.onCandle((candle) => {
  let close = candle.close;

  let fastMA = ta.ema(close, fastLen);
  let slowMA = ta.ema(close, slowLen);
  chart.plot(fastMA, "Fast MA(" + fastLen + ")", "#2196F3");
  chart.plot(slowMA, "Slow MA(" + slowLen + ")", "#FF9800");

  // WARMUP: skip until both MAs have finite values, keeping memory in sync.
  if (isNaN(fastMA) || isNaN(slowMA)) {
    prevFast = fastMA;
    prevSlow = slowMA;
    return;
  }

  // ── 1. RECONCILE — read what we hold from the broker ──────────────────────
  let positions = strategy.positions({ tag: posTag });
  let currentSide = positions.length > 0 ? positions[0].side : "";

  // ── 2. SIGNALS — only a FRESH crossover on this bar produces a signal ─────
  let crossUp = prevFast > 0 && prevFast <= prevSlow && fastMA > slowMA;
  let crossDn = prevFast > 0 && prevFast >= prevSlow && fastMA < slowMA;
  let signal = "";
  if (crossUp) { signal = "buy"; }
  if (crossDn) { signal = "sell"; }
  prevFast = fastMA;
  prevSlow = slowMA;

  // ── 3. EXECUTION — hold / flip / open ─────────────────────────────────────
  if (signal == "") { return; }

  // Same direction as the signal — hold, no churn.
  let opposing = positions.filter((p) => p.side != signal).length;
  if (positions.length > 0 && opposing == 0) {
    console.log("[bar " + candleIndex + "] HOLD " + currentSide + " (" + positions.length + " pos) — signal still " + signal);
    return;
  }

  // Direction change (or an opposite leftover) — close the old position FIRST.
  if (positions.length > 0) {
    let flat = trade.closeAll(positions, {
      reason: "Direction flip: " + currentSide + " → " + signal,
      tags: ["ex2", "flip"]
    });
    console.log("[bar " + candleIndex + "] CLOSE " + currentSide + " (" + flat.closed + "/" + positions.length + " closed) before flipping to " + signal);
  }

  // Open the new position.
  let result = signal == "buy"
    ? trade.buy({
        symbol: sym,
        size: { lots: lotSize },
        comment: posTag + "_" + signal.toUpperCase(),
        reason: "Fast MA crossed above slow MA",
        context: { fastMA: fastMA, slowMA: slowMA, close: close },
        tags: ["ex2", signal]
      })
    : trade.sell({
        symbol: sym,
        size: { lots: lotSize },
        comment: posTag + "_" + signal.toUpperCase(),
        reason: "Fast MA crossed below slow MA",
        context: { fastMA: fastMA, slowMA: slowMA, close: close },
        tags: ["ex2", signal]
      });

  if (result.success) {
    console.log("[bar " + candleIndex + "] OPEN " + signal + " " + lotSize.toFixed(2) + " lots @ " + close.toFixed(2) + " (fast=" + fastMA.toFixed(2) + " slow=" + slowMA.toFixed(2) + ")");
  } else if (result.error.code != "HISTORICAL_BAR") {
    console.log("[bar " + candleIndex + "] OPEN " + signal + " rejected: " + result.error.code + " — " + result.error.message + " (self-heals next bar)");
  }
});