// XAUUSD M15, long only. Run from the repository root:
// node mybacktests/tools/qsto.mjs mybacktests/qs/rsi-recovery.qs
// node mybacktests/qs/rsi-recovery.mjs --from 2025-01 --to 2025-03 --jsonl

mode({ type: "backtest", name: "RSI Recovery" });
broker({ adapter: "sim", config: {
  initial_capital: 10000,
  execution_strategy: "bar-match-hedging",
  fee_model: "per-lot",
  per_lot_fee: 1,
  spread: 0.50,
  candle_price: "mid"
} });
candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });

const posTag = "RSIRECOVERY";
let previous = -1;

event.onCandle((candle) => {
  let current = ta.rsi(candle.close, 14);
  if (current == null || isNaN(current)) {
    previous = -1;
    return;
  }

  let recovered = previous >= 0 && previous <= 30 && current > 30;
  let reachedMidline = previous >= 0 && previous <= 50 && current > 50;
  previous = current;

  // A jump through both thresholds has already reached the exit level.
  if (reachedMidline) {
    let positions = strategy.positions({ tag: posTag });
    if (positions.length > 0) {
      trade.closeAll(positions, { reason: "RSI crossed above 50" });
    }
  } else if (recovered && strategy.positions({ tag: posTag }).length == 0) {
    trade.buy({
      symbol: "XAUUSD",
      size: { lots: 0.02 },
      comment: posTag + "_BUY",
      reason: "RSI crossed above 30"
    });
  }
});
