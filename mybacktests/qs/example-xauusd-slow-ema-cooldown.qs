// XAUUSD 15m — slow EMA long/flat with cooldown
// Enter when EMA(192) > EMA(768). Exit on the reverse ordering.
// After a successful exit, skip 96 observed bars before re-entry.
// Uses the bundled monthly XAUUSD 15m parquet files and 0.02 lots.
// Bar-close mid pricing, 0.50 spread, 1 per lot per side, -30 swap points.
// Run from the repository root after npm run build:
// node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-xauusd-slow-ema-cooldown.qs --file mybacktests/ohlc --from 1704067200 --to 1719791999 --jsonl-full --summary-json
// H1 2025: use --from 1735689600 --to 1751327999 instead.
// H1 2024 / H1 2025: +3.4164% / +6.9204%, 7 / 8 closed trades.
// Max marked drawdown, sampled daily: 3.007022% / 4.678972%.
// The cooldown did not lower close counts versus the paired confirmation variant.

mode({ type: "backtest", name: "XAUUSD slow EMA long/flat" });
broker({ adapter: "sim", config: {
  initial_capital: 10000, execution_strategy: "bar-match-hedging",
  fee_model: "per-lot", per_lot_fee: 1, spread: 0.50,
  swap_long: -30, swap_short: -30, candle_price: "mid"
} });
candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });

let priorBelow = false;
let cooldown = 0;
event.onCandle((bar) => {
  const fast = ta.ema(bar.close, 192);
  const slow = ta.ema(bar.close, 768);
  if (fast == null || slow == null || isNaN(fast) || isNaN(slow)) return;
  const below = fast <= slow;
  const exit = below;
  priorBelow = below;
  const positions = strategy.positions({tag: "SLOWEMA"});
  if (positions.length > 0 && exit) {
    const result = trade.closeAll(positions, {reason: "Slow EMA exit"});
    if (result.closed > 0) cooldown = 96;
    return;
  }
  if (cooldown > 0) {
    cooldown = cooldown - 1;
    return;
  }
  if (!below && positions.length == 0)
    trade.buy({symbol: "XAUUSD", size: {lots: 0.02}, comment: "SLOWEMA"});
});