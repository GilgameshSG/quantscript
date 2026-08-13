// ── Canonical Engine Guard ──────────────────────────────────────────────────
// @quantscript/sim-broker is the sole owner of SimEngine. Lang re-exports it.
// This test fails if anyone ever re-introduces a forked engine copy in lang.

import { describe, it, expect } from 'vitest';
import {
  SimEngine as LangSimEngine,
  BarMatchHedging as LangBarMatchHedging,
  getBuiltinStrategy as LangGetBuiltinStrategy,
  DEFAULT_STRATEGY_CONFIG as LangDefaultConfig,
} from '../src/index.ts';
import {
  SimEngine,
  BarMatchHedging,
  getBuiltinStrategy,
  DEFAULT_STRATEGY_CONFIG,
} from '@quantscript/sim-broker';

describe('canonical engine identity', () => {
  it('lang re-exports the exact SimEngine class from sim-broker', () => {
    expect(LangSimEngine).toBe(SimEngine);
  });

  it('lang re-exports the same strategy presets and registry', () => {
    expect(LangBarMatchHedging).toBe(BarMatchHedging);
    expect(LangGetBuiltinStrategy).toBe(getBuiltinStrategy);
    expect(LangDefaultConfig).toBe(DEFAULT_STRATEGY_CONFIG);
  });
});
