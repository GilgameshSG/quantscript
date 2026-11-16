// RSI Mean-Reversion Strategy — Paper Mode
//
// Buys when RSI drops below 30 (oversold), closes when RSI recovers above 50.
// Uses event.onCandle() for per-bar iteration and trade.buy()/trade.closePosition().

candles({ symbol: "BTCUSD", resolution: "1m", bars: 120, adapter: "demotrader.net" });

mode({ type: "forwardtest", script_name: "RSI Forwardtest Live Test" });

const rsiLength = input.int(14, "RSI Length");

state.entries = state.entries ?? 0;

event.onCandle((df) => {
  if (candleIndex < rsiLength) return;

  let rsi = ta.rsi(df.close, rsiLength);
  if (rsi === null) return;

  chart.plot(rsi, "RSI");

  // Check current positions
  let hasLong = false;
  for (const pos of trade.positions()) {
    if (pos.side == "long") hasLong = true;
  }

  // Entry: RSI oversold + not already long
  if (rsi < 30 && !hasLong) {
    trade.buy({
      symbol: frame.symbol ?? "BTCUSD",
      qty: 0.01,
      comment: "Long",
      reason: "RSI oversold (" + rsi.toFixed(2) + ")",
      tags: ["rsi", "mean_reversion"]
    });
    state.entries += 1;
  }

  // Exit: RSI recovered + long position open
  if (rsi > 50 && hasLong) {
    for (const pos of trade.positions()) {
      if (pos.side == "long") {
        trade.closePosition({ positionId: pos.id });
      }
    }
  }
});
