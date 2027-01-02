import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { DrawdownDuration, summarizeDrawdowns } from './trade-drawdown-duration';

const curve = (...values: number[]) => values.map((equity, i) => ({ equity, time: i * 900 }));
const render = (...values: number[]) => renderToStaticMarkup(<DrawdownDuration curve={curve(...values)} />);

describe('drawdown duration', () => {
  it('reports separate spells and truncates after ten', () => {
    const values = Array.from({ length: 12 }, () => [100, 90]).flat();
    expect(summarizeDrawdowns(curve(...values))).toHaveLength(12);
    expect(render(...values)).toContain('…2 more');
  });
  it('uses the latest peak and includes the recovery interval', () => {
    expect(summarizeDrawdowns(curve(100, 100, 80, 95, 110))).toEqual([
      { start: 900, end: 3600, bars: 3, seconds: 2700, depth: 20, troughEquity: 80, endEquity: 110, ongoing: false },
    ]);
    expect(render(100, 100, 80, 95, 110)).toContain('3 bars (45m)');
  });
  it('handles flat, rising and empty curves', () => {
    for (const values of [[], [100, 100, 101]]) expect(render(...values)).toContain('No drawdown periods.');
  });
  it('marks an unfinished recovery', () => {
    expect(render(100, 85, 95)).toContain('(ongoing)');
    expect(render(100, 85, 100)).toContain('Current: recovered');
  });
  it('identifies missing curves', () => {
    expect(renderToStaticMarkup(<DrawdownDuration />)).toContain('Drawdown duration unavailable for this report.');
  });
});
