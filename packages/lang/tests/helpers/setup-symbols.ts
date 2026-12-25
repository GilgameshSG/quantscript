// Test fixtures for the interpreter-driven tests that trade synthetic symbols.
// Registered in the host layer (registerSymbols) so they survive the per-run
// resetUserSymbols() that prepareSymbolDefinitions() performs.

import { registerSymbols } from '../../src/index.ts';

const GENERIC = {
  point: 0.01,
  digits: 2,
  contractSize: 1,
  tickValue: 1,
  lotStep: 0.01,
  minLot: 0.01,
  maxLot: 100_000,
  currencyBase: 'USD',
  currencyProfit: 'USD',
  currencyMargin: 'USD',
  defaultSpread: 10,
};

registerSymbols({
  TEST: GENERIC,
  BTCUSDT: GENERIC,
});
