// The starter strategy that used to autoload in Labs. Hosts load it on demand
// from the empty report pane instead of prefilling the editor on page open.
export const EXAMPLE_SCRIPT_TITLE = 'trend-follow.qs';

export const EXAMPLE_SCRIPT = `// Trend Follow — EMA crossover strategy on the sample XAUUSD 15m candles.
// Load your own CSV/parquet with "Load file…", edit, and press Run1.
mode({ mode_type: "backtest", script_name: "Trend Follow" });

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

const sym = "XAUUSD";

// User inputs — editable in the Strategy Parameters form or the CLI .mjs port.
const fastLen = input.int(50, "Fast MA Length");
const slowLen = input.int(200, "Slow MA Length");
const lotSize = input.float(0.02, "Position Lots");

const posTag = "LABS";
let prevFast = 0;
let prevSlow = 0;

event.onCandle((candle) => {
  let close = candle.close;
  let fastMA = ta.ema(close, fastLen);
  let slowMA = ta.ema(close, slowLen);
  chart.plot(fastMA, "Fast MA(" + fastLen + ")", "#2196F3");
  chart.plot(slowMA, "Slow MA(" + slowLen + ")", "#FF9800");

  if (isNaN(fastMA) || isNaN(slowMA)) {
    prevFast = fastMA;
    prevSlow = slowMA;
    return;
  }

  let positions = strategy.positions({ tag: posTag });
  let currentSide = positions.length > 0 ? positions[0].side : "";

  let crossUp = prevFast > 0 && prevFast <= prevSlow && fastMA > slowMA;
  let crossDn = prevFast > 0 && prevFast >= prevSlow && fastMA < slowMA;
  let signal = "";
  if (crossUp) { signal = "buy"; }
  if (crossDn) { signal = "sell"; }
  prevFast = fastMA;
  prevSlow = slowMA;

  if (signal == "") { return; }

  let opposing = positions.filter((p) => p.side != signal).length;
  if (positions.length > 0 && opposing == 0) { return; }

  if (positions.length > 0) {
    trade.closeAll(positions, {
      reason: "Direction flip: " + currentSide + " to " + signal,
      tags: ["labs", "flip"]
    });
  }

  let result = signal == "buy"
    ? trade.buy({
        symbol: sym,
        size: { lots: lotSize },
        comment: posTag + "_" + signal.toUpperCase(),
        reason: "Fast MA crossed above slow MA",
        context: { fastMA: fastMA, slowMA: slowMA, close: close },
        tags: ["labs", signal]
      })
    : trade.sell({
        symbol: sym,
        size: { lots: lotSize },
        comment: posTag + "_" + signal.toUpperCase(),
        reason: "Fast MA crossed below slow MA",
        context: { fastMA: fastMA, slowMA: slowMA, close: close },
        tags: ["labs", signal]
      });

  if (result.success) {
    console.log("[bar " + candleIndex + "] OPEN " + signal + " " + lotSize.toFixed(2) + " lots @ " + close.toFixed(2));
  } else if (result.error.code != "HISTORICAL_BAR") {
    console.log("[bar " + candleIndex + "] OPEN " + signal + " rejected: " + result.error.code + " — " + result.error.message);
  }
});
`;
