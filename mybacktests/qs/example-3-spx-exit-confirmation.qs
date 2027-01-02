// Example 3 — SPX daily SMA signal with two-close exit confirmation
// SIGNAL: Enter long on the observation after SMA(50) exceeds SMA(15).
// EXIT: Close after two consecutive closes with SMA(50) <= SMA(15),
// executing on the next observed daily reference price.
// MODEL: One unit, initial cash 10000, zero spread and slippage.
// Signals use daily closes.
//
// Bundled input: deterministic synthetic data in data/spx-reference/SPX_1d_YYYY-MM.csv.
// The 60 monthly files cover 1,304 weekday sessions from 2021-01 through 2025-12.
// Schema: timestamp,open,high,low,close,volume (UTC midnight Unix seconds, zero volume).
// Regenerate with node mybacktests/tools/generate-spx-synthetic.mjs.
// S&P DJI licensing restricts redistribution of real index levels (see data/spx-reference/README.md).
// Run from the repository root after npm run build:
// node packages/lang/dist/cli/index.js run1 mybacktests/qs/example-3-spx-exit-confirmation.qs --file data/spx-reference --from 1609459200 --to 1704067199 --jsonl-full --summary-json
// For 2024–2025 use --from 1704067200 --to 1767225599.
// Alternative provider sample (different instrument data and results):
// node mybacktests/tools/fetch-ohlc.mjs --symbol US500 --timeframe 1d --from 2021-01 --to 2025-12 --out data/us500
// US500 parquet is not the reference CSV. To use provider data, supply
// monthly SPX-named daily CSVs with the schema above.

// Daily SPX price-index proxy. One synthetic candle per weekday.
mode({ type: "backtest", name: "SPX SMA candidate group" });
broker({ adapter: "sim", config: { initial_capital: 10000, spread: 0, slippage: 0 } });
candles({ adapter: "csv", symbol: "SPX", resolution: "1d", instruments: {
  SPX: { asset_class: "unknown", is_cfd: false, point: 0.01, digits: 2,
    contract_size: 1, tick_value: 0.01, lot_step: 1, min_lot: 1, max_lot: 1, currency_profit: "USD" }
} });

let prior = null;
let priorExit = false;
let confirmedExit = false;
event.onCandle((bar) => {
 const longSma=ta.sma(bar.close,50);
 const shortSma=ta.sma(bar.close,15);
 const target=prior;
 const exit=confirmedExit;
 prior=longSma==null||shortSma==null||isNaN(longSma)||isNaN(shortSma)?null:longSma>shortSma;
 const exitSignal=prior==false;
 confirmedExit=priorExit && exitSignal;
 priorExit=exitSignal;
 if(target==null)return;
 const positions=strategy.positions({tag:"DUAL_SMA"});
 if(target&&positions.length==0)trade.buy({symbol:"SPX",qty:1,comment:"DUAL_SMA"});
 else if(exit&&positions.length>0)trade.closeAll(positions,{reason:"Prior SMA(50) at or below SMA(15)"});
});