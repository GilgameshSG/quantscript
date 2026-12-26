// The starter indicator that used to autoload in Labs. Hosts load it on demand
// from the empty report pane instead of prefilling the editor on page open.
export const EXAMPLE_SCRIPT_TITLE = 'ema-rsi.qs';

export const EXAMPLE_SCRIPT = `// EMA + RSI — a first indicator to run against the sample candles.
// Load your own CSV/parquet with "Load file…", edit, and press Run1.
mode({ mode_type: "indicator", script_name: "EMA + RSI" });

candles({ symbol: "XAUUSD", resolution: "15m", adapter: "parquet" });

const fastLen = input.int(20, "Fast EMA", 2, 200);
const slowLen = input.int(50, "Slow EMA", 2, 500);
const rsiLen  = input.int(14, "RSI Length", 2, 100);

event.onCandle((candle) => {
  chart.plot(ta.ema(candle.close, fastLen), "EMA fast", "#2962FF");
  chart.plot(ta.ema(candle.close, slowLen), "EMA slow", "#FF6D00");
  chart.plot(ta.rsi(candle.close, rsiLen), "RSI", "#7E57C2", { pane: "oscillator" });
});
`;
