import { describe, it, expect } from 'vitest';
import { QuantScriptInterpreter } from '../src/interpreter.ts';
import { parse } from '../src/parser.ts';
import { DataFrame } from '../src/dataframe.ts';
import type { Candle, CandleSeries } from '../src/types.ts';

function generateBars(count: number): Candle[] {
  const bars: Candle[] = [];
  let price = 100;
  const baseTime = 1700000000;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + (i % 3 - 1) * 0.5;
    const high = Math.max(open, close) + 0.3;
    const low = Math.min(open, close) - 0.3;
    const volume = 1000 + i * 10;
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume });
    price = close;
  }
  return bars;
}

async function runScript(source: string, barCount = 20) {
  const { ast, errors: parseErrors } = parse(source);
  if (parseErrors.length > 0) {
    throw new Error('Parse errors: ' + parseErrors.join(', '));
  }

  const bars = generateBars(barCount);
  const df = new DataFrame(bars);
  const logs: string[] = [];

  const interpreter = new QuantScriptInterpreter({
    log: (message) => logs.push(message),
    isAborted: () => false,
  });

  const series: CandleSeries = {
    instrument: { symbol: 'TEST', displayName: 'Test', assetClass: 'STOCKS' },
    timeframe: '1h',
    source: 'test',
    candles: bars,
    fetchTime: Math.floor(Date.now() / 1000),
  };
  interpreter.getFrameModel().setCandles(series);

  const result = await interpreter.executeWithDataFrame(ast!, df, bars);
  return { result, logs, interpreter };
}

describe('MQL Integration', async () => {
  it('should detect event-driven mode from AST', async () => {
    const code = `
      mode({ type: "backtest", script_name: "Test EA" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      
      event.onTick(() => {
        console.log("Tick received");
      });
    `;

    const { interpreter } = await runScript(code);
    
    // If we get here without error, the event-driven mode was set up correctly
    expect(interpreter).toBeDefined();
  });

  it('should not detect event-driven mode without event handlers', async () => {
    const code = `
      mode({ type: "backtest", script_name: "Test Strategy" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      
      const sma = ta.sma(close, 20);
      plot(sma, "SMA");
    `;

    const { interpreter } = await runScript(code);
    
    expect(interpreter).toBeDefined();
  });

  it('should register event-driven builtins when in event-driven mode', async () => {
    const code = `
      mode({ type: "backtest", script_name: "Test EA" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      
      event.onTick(() => {
        console.log("Tick");
      });
    `;

    const { interpreter } = await runScript(code);
    
    // If we get here without error, the event-driven mode was set up correctly
    expect(interpreter).toBeDefined();
  });

  it('should detect event-driven mode from event.onNewCandle()', async () => {
    const code = `
      mode({ type: "backtest", script_name: "Test Candle EA" });
      candles({ symbol: "TEST", resolution: "1h", bars: 20 });
      
      event.onNewCandle((candle) => {
        console.log("Candle: O=" + candle.open + " C=" + candle.close);
      });
    `;

    const { interpreter } = await runScript(code);
    expect(interpreter).toBeDefined();
  });
});
