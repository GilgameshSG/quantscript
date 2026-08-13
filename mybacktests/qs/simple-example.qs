// ─────────────────────────────────────────────────────────────────────────────
// Simple Example — XAUUSD M15 Moving-Average Crossover (bar-close fills)
// ─────────────────────────────────────────────────────────────────────────────
//
// A minimal trend-following template strategy:
//
//   SIGNAL:  Fast EMA crosses ABOVE slow EMA  → BUY  (0.02 lots)
//            Fast EMA crosses BELOW slow EMA  → SELL (0.02 lots)
//   FLIP:    If a position is already open and the signal direction changes,
//            the old position is CLOSED first, then the new one is opened.
//   HOLD:    If a position is open and the signal direction is unchanged,
//            nothing happens (no churn).
//
// Data: XAUUSD 15m parquet files in mybacktests/ohlc (XAUUSD_15m_*.parquet).
//
// Run:  node mybacktests/tools/qsto.mjs mybacktests/qs/simple-example.qs
//       then node the generated .mjs --jsonl (see mjs-backtest workflow)
// ─────────────────────────────────────────────────────────────────────────────

mode(mode_type: "backtest", script_name: "Simple Example");

broker(adapter: "sim", config: {
  initial_capital: 10000,
  execution_strategy: "bar-match-hedging",
  fee_model: "per-lot",
  per_lot_fee: 1,
  spread: 0.50,
  swap_long: -30,
  swap_short: -30,
  candle_price: "mid"
});

candles(adapter: "parquet", symbol: "XAUUSD", resolution_type: "15m"); // 15m main bars, bar-close fills

// ── Symbol ───────────────────────────────────────────────────────────────────
const sym = "XAUUSD";

// ── Moving-average parameters ────────────────────────────────────────────────
const fastLen = input.int(50, "Fast MA Length");   // fast EMA period
const slowLen = input.int(200, "Slow MA Length");   // slow EMA period
const lotSize = input.float(0.02, "Position Lots"); // 0.02 lots = 0.10 lots at 50k scaled to 10k capital (same risk density)

// ── Ownership ────────────────────────────────────────────────────────────────
// Position comments are prefixed with this tag. Broker introspection filters
// on comment prefix, so we only ever manage our own trades.
const posTag = "SIMPLE";

// ── Crossover state (previous bar's MA values) ───────────────────────────────
let prevFast = 0;
let prevSlow = 0;

// ── Main Candle Loop ─────────────────────────────────────────────────────────
event.onCandle((candle) => {
  // Warmup: recursive indicators need ~3x their period to converge
  if (candleIndex < slowLen * 3) { return; }

  let close = candle.close;

  let fastMA = ta.ema(close, fastLen);
  let slowMA = ta.ema(close, slowLen);
  chart.plot(fastMA, "Fast MA(" + fastLen + ")", "#2196F3");
  chart.plot(slowMA, "Slow MA(" + slowLen + ")", "#FF9800");

  // Skip until both MAs have finite values (period not yet satisfied)
  if (isNaN(fastMA) || isNaN(slowMA)) {
    prevFast = fastMA;
    prevSlow = slowMA;
    return;
  }

  // ── Signal: only a FRESH crossover on this bar triggers a trade ──────────
  let crossUp = prevFast > 0 && prevFast <= prevSlow && fastMA > slowMA;
  let crossDn = prevFast > 0 && prevFast >= prevSlow && fastMA < slowMA;
  let signal = "";
  if (crossUp) { signal = "buy"; }
  if (crossDn) { signal = "sell"; }
  prevFast = fastMA;
  prevSlow = slowMA;

  if (signal == "") { return; }

  // ── Reconcile: what do we currently hold? ────────────────────────────────
  let positions = trade.positions({ tag: posTag });
  let currentSide = positions.length > 0 ? positions[0].side : "";
  let opposing = positions.filter((p) => p.side != signal).length;

  // Same direction as the signal — hold, no churn
  if (positions.length > 0 && opposing == 0) {
    console.log("[bar " + candleIndex + "] HOLD " + currentSide + " (" + positions.length + " pos) — signal still " + signal);
    return;
  }

  // Direction change (or an opposite leftover) — close the old position FIRST
  if (positions.length > 0) {
    let flat = trade.closeAll(positions, {
      reason: "Direction flip: " + currentSide + " → " + signal,
      tags: ["simple", "flip"]
    });
    console.log("[bar " + candleIndex + "] ✖ CLOSE " + currentSide + " (" + flat.closed + "/" + positions.length + " closed) before flipping to " + signal);
  }

  // ── Open the new position ────────────────────────────────────────────────
  let orderParams = {
    symbol: sym,
    size: { lots: lotSize },
    comment: posTag + "_" + signal.toUpperCase(),  // comment prefix = posTag, matched by introspection
    reason: signal == "buy" ? "Fast MA crossed above slow MA" : "Fast MA crossed below slow MA",
    context: { fastMA: fastMA, slowMA: slowMA, close: close },
    tags: ["simple", signal]
  };
  let result = signal == "buy" ? trade.buy(orderParams) : trade.sell(orderParams);

  if (result.success) {
    console.log("[bar " + candleIndex + "] ◆ OPEN " + signal + " " + lotSize.toFixed(2) + " lots @ " + close.toFixed(2) + " (fast=" + fastMA.toFixed(2) + " slow=" + slowMA.toFixed(2) + ")");
  } else if (result.error.code != "HISTORICAL_BAR") {
    console.log("[bar " + candleIndex + "] ✗ OPEN " + signal + " rejected: " + result.error.code + " — " + result.error.message + " (self-heals next bar)");
  }
});