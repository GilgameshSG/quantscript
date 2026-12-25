// ─────────────────────────────────────────────────────────────────────────────
// Example 3 — User-defined symbol (XNOUSD 15m, crypto CFD, synthetic fixture)
// ─────────────────────────────────────────────────────────────────────────────
//
// Shows how to trade a symbol the built-in catalog does not carry. XNOUSD is
// not one of the catalogued symbols, so without a definition the run stops with
// "Unknown symbol". Declaring it in candles({ instruments }) supplies the
// contract mechanics (contract size, point, lot bounds) and its sessions; the
// engine, trade.contractSize() and trade.symbolInfo() then use that definition.
//
// DATA     mybacktests/ohlc-fixtures/XNOUSD_15m_2025-01.csv — a small synthetic
//          fixture (320 bars, January 2025). No real XNOUSD feed is shipped.
//
// ENTRY    Fast EMA crosses above slow EMA → buy 0.5 lots (contract size 100 →
//          50 base units).
// EXIT     Fast EMA crosses below slow EMA → close the open position.
//
// Run from the repository root:
//   node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-3-defined-symbol.qs \
//     --from 1735689600 --to 1735775999 --journal-dir temp/e2e-runs
// Or convert to a standalone port first:
//   node mybacktests/tools/qsto.mjs mybacktests/qs/example-3-defined-symbol.qs
//   node mybacktests/qs/example-3-defined-symbol.mjs --from 2025-01 --to 2025-01
// ─────────────────────────────────────────────────────────────────────────────

mode({ type: "backtest", name: "Example 3 - Defined Symbol" });

broker({ adapter: "sim", config: {
  initial_capital: 10000,
  execution_strategy: "bar-match-hedging",
  fee_model: "per-lot",
  per_lot_fee: 1,
  spread: 0.01,
  candle_price: "mid"
} });

candles({
  symbol: "XNOUSD",
  resolution: "15m",
  adapter: "csv",
  file: "../ohlc-fixtures",
  instruments: {
    XNOUSD: {
      asset_class: "crypto",
      is_cfd: true,
      description: "Nano vs US Dollar (synthetic fixture)",
      point: 0.001,
      digits: 3,
      contract_size: 100,
      tick_value: 1,
      lot_step: 0.01,
      min_lot: 0.01,
      max_lot: 50,
      default_spread: 10,
      currency_base: "XNO",
      currency_profit: "USD",
      currency_margin: "USD",
      sessions: {
        timezone_offset: "+00:00",
        quotes: {
          sun: [],
          mon: [{ start: "00:00", end: "23:59" }],
          tue: [{ start: "00:00", end: "23:59" }],
          wed: [{ start: "00:00", end: "23:59" }],
          thu: [{ start: "00:00", end: "23:59" }],
          fri: [{ start: "00:00", end: "23:59" }],
          sat: []
        },
        tradable: {
          sun: [],
          mon: [{ start: "00:00", end: "23:00" }],
          tue: [{ start: "00:00", end: "23:00" }],
          wed: [{ start: "00:00", end: "23:00" }],
          thu: [{ start: "00:00", end: "23:00" }],
          fri: [{ start: "00:00", end: "23:00" }],
          sat: []
        }
      }
    }
  }
});

const sym = "XNOUSD";
const fastLen = input.int(10, "Fast MA Length");
const slowLen = input.int(30, "Slow MA Length");
const lotSize = input.float(0.5, "Position Lots");
const posTag = "EX3";

let prevFast = 0;
let prevSlow = 0;

event.onCandle((candle) => {
  let close = candle.close;

  let fastMA = ta.ema(close, fastLen);
  let slowMA = ta.ema(close, slowLen);
  chart.plot(fastMA, "Fast MA(" + fastLen + ")", "#2196F3");
  chart.plot(slowMA, "Slow MA(" + slowLen + ")", "#FF9800");

  if (candleIndex == 0) {
    let info = trade.symbolInfo(sym);
    console.log("EX3_MECHANICS " + info.contractSize + " " + info.assetClass + " " + info.isCfd + " " + info.sessionStatus);
  }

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
      reason: "Direction flip: " + currentSide + " → " + signal,
      tags: ["ex3", "flip"]
    });
  }

  let result = signal == "buy"
    ? trade.buy({
        symbol: sym,
        size: { lots: lotSize },
        comment: posTag + "_BUY",
        reason: "Fast MA crossed above slow MA",
        tags: ["ex3", signal]
      })
    : trade.sell({
        symbol: sym,
        size: { lots: lotSize },
        comment: posTag + "_SELL",
        reason: "Fast MA crossed below slow MA",
        tags: ["ex3", signal]
      });

  if (result.success) {
    console.log("[bar " + candleIndex + "] OPEN " + signal + " " + lotSize.toFixed(2) + " lots @ " + close.toFixed(3) + " qty=" + result.qty);
  }
});
