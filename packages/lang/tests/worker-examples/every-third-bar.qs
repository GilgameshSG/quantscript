// Every Third Bar Test Strategy — Deterministic Test
//
// Enters on every 3rd bar, exits on every 5th bar.
// Used for testing worker state persistence across invocations.

candles({ symbol: "BTCUSD", resolution: "1m", bars: 120, adapter: "demotrader.net" });

mode({ type: "forwardtest", script_name: "Every Third Bar Test" });

state.count = state.count ?? 0;

event.onCandle((df) => {
  state.count += 1;

  // Check current positions
  let hasLong = false;
  for (const pos of trade.positions()) {
    if (pos.side == "long") hasLong = true;
  }

  if (state.count % 3 === 0 && !hasLong) {
    trade.buy({
      symbol: frame.symbol ?? "BTCUSD",
      qty: 0.01,
      comment: "Long",
      reason: "Every 3rd bar (count=" + state.count + ")",
      tags: ["test"]
    });
  }

  if (state.count % 5 === 0 && hasLong) {
    for (const pos of trade.positions()) {
      if (pos.side == "long") {
        trade.closePosition({ positionId: pos.id });
      }
    }
  }
});
