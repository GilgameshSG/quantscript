import { describe, it, expect } from 'vitest';
import { JsonlSink } from '../src/jsonl-sink.ts';
import type { RunEvent } from '../src/types.ts';

function event(data: Record<string, unknown>): RunEvent {
  return {
    seq: 1, ts: 1704067200000, bar_time: 1704067200, run_id: 'run_test',
    mode: 'backtest', level: 'INFO', type: 'trade.filled', source: 'engine',
    symbol: 'EURUSD', timeframe: '15m', data,
  };
}

describe('JsonlSink number precision (QS-020)', () => {
  it('preserves 5-digit FX prices and sub-0.0001 quantities', () => {
    const sink = new JsonlSink({ mode: 'buffer' });
    sink.write(event({ price: 1.11688, qty: 0.00012, pnl: 5.600000000000001 }));
    const parsed = JSON.parse(sink.getLines()[0]);
    expect(parsed.data.price).toBe(1.11688);
    expect(parsed.data.qty).toBe(0.00012);
    expect(parsed.data.pnl).toBe(5.6);
  });

  it('still cleans float noise', () => {
    const sink = new JsonlSink({ mode: 'buffer' });
    sink.write(event({ sum: 0.1 + 0.2 }));
    const parsed = JSON.parse(sink.getLines()[0]);
    expect(parsed.data.sum).toBe(0.3);
  });
});