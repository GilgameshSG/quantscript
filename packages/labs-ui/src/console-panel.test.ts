import { describe, expect, it } from 'vitest';
import { consoleLineVisible, consoleRenderPlan } from './console-panel';
import type { ConsoleEntry } from './use-playground';

const line = (n: number): ConsoleEntry => ({ line: `line ${n}`, level: 'info', rank: 1 });

describe('consoleRenderPlan', () => {
  it('appends from the last rendered index for the same array', () => {
    const lines = [line(1), line(2), line(3)];
    expect(consoleRenderPlan({ lines, rendered: 1 }, lines)).toEqual({ reset: false, start: 1 });
  });

  it('resets when the host swapped in a new array, whatever its length', () => {
    const before = Array.from({ length: 7 }, (_, i) => line(i));
    // A re-run that refills the console past the old count before the next
    // poll — the case a length comparison misses.
    const next = Array.from({ length: 200 }, (_, i) => line(i));
    expect(consoleRenderPlan({ lines: before, rendered: 7 }, next)).toEqual({ reset: true, start: 0 });
    expect(consoleRenderPlan({ lines: before, rendered: 7 }, [])).toEqual({ reset: true, start: 0 });
  });

  it('resets when the same array shrank', () => {
    const lines = [line(1)];
    expect(consoleRenderPlan({ lines, rendered: 5 }, lines)).toEqual({ reset: true, start: 0 });
  });
});

describe('consoleLineVisible', () => {
  it('hides lines below the selected minimum level', () => {
    expect(consoleLineVisible(0, 'debug')).toBe(true);
    expect(consoleLineVisible(1, 'warn')).toBe(false);
    expect(consoleLineVisible(3, 'warn')).toBe(true);
    expect(consoleLineVisible(4, 'warn')).toBe(true);
  });
});
