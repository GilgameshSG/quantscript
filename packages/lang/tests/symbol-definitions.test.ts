import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import {
  extractDataConfig,
  extractInstrumentDeclarations,
  symbolDefKeyError,
} from '../src/strategy-config.ts';
import {
  validateSymbolDefinition,
  prepareSymbolDefinitions,
  assertRunSymbolsKnown,
  prepareAndAssertRunSymbols,
  unknownSymbolMessage,
} from '../src/symbol-resolution.ts';
import { QuantScriptRuntimeError, QuantScriptUnknownSymbolError } from '../src/errors.ts';
import { resolveSymbol } from '@quantscript/data';

const XNO_DEF = `{
  asset_class: "crypto", is_cfd: true,
  point: 0.01, digits: 2, contract_size: 100, tick_value: 1,
  lot_step: 0.01, min_lot: 0.01, max_lot: 50,
  currency_base: "XNO", currency_profit: "USD", currency_margin: "USD"
}`;

function parseOk(source: string) {
  const { ast, errors } = parse(source);
  expect(errors).toEqual([]);
  expect(ast).not.toBeNull();
  return ast!;
}

describe('candles({ instruments }) parsing', () => {
  it('reads a symbol definition from the object literal', () => {
    const ast = parseOk(`candles({ symbol: "XNOUSD", resolution: "1h", instruments: { XNOUSD: ${XNO_DEF} } });`);
    const entries = extractInstrumentDeclarations(ast.candlesDecls!);
    expect(entries).toHaveLength(1);
    expect(entries[0].symbol).toBe('XNOUSD');
    expect(entries[0].definition.contract_size).toBe(100);
    expect(entries[0].definition.asset_class).toBe('crypto');

    const data = extractDataConfig(ast.candlesDecls!);
    expect(Object.keys(data.instruments ?? {})).toEqual(['XNOUSD']);
  });

  it('accumulates definitions across multiple candles() declarations', () => {
    const ast = parseOk(`
      candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });
      candles({ symbol: "XAUUSD", instruments: { XAUUSD: ${XNO_DEF} } });
    `);
    const entries = extractInstrumentDeclarations(ast.candlesDecls!);
    expect(entries.map((e) => e.symbol)).toEqual(['XNOUSD', 'XAUUSD']);
  });

  it('accepts a based_on fork without parse errors', () => {
    parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: { based_on: "BTCUSD", contract_size: 50 } } });`);
  });

  it('rejects a script sessions block at parse time (sessions are venue-only)', () => {
    const { errors } = parse(
      `candles({ symbol: "XNOUSD", instruments: { XNOUSD: { point: 0.01, sessions: { timezone_offset: "+02:00", quotes: { mon: [] } } } } });`,
    );
    expect(errors.some((e) => e.includes('Unknown symbol definition key "sessions"'))).toBe(true);
  });

  it('rejects a misspelled definition key with a suggestion', () => {
    const { errors } = parse(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: { contract_sizee: 100 } } });`);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('Unknown symbol definition key "contract_sizee"'))).toBe(true);
    expect(errors.some((e) => e.includes('did you mean "contract_size"'))).toBe(true);
  });

  it('lists the accepted keys when there is no close suggestion', () => {
    expect(symbolDefKeyError('zzzzzzzz')).toContain('known keys:');
    expect(symbolDefKeyError('point')).toBeNull();
    expect(symbolDefKeyError('based_on')).toBeNull();
  });
});

describe('validateSymbolDefinition', () => {
  const base = {
    point: 0.01,
    digits: 2,
    contract_size: 100,
    tick_value: 1,
    lot_step: 0.01,
    min_lot: 0.01,
    max_lot: 50,
    currency_profit: 'usd',
  };

  it('normalises mechanics, currencies and the legacy asset-class label', () => {
    const input = validateSymbolDefinition('XNOUSD', {
      ...base,
      asset_class: 'CRYPTO',
      is_cfd: true,
      currency_base: ' xno ',
      currency_margin: 'usd',
      aliases: [' NANO '],
      description: 'Nano',
    });
    expect(input.mechanics).toMatchObject({ point: 0.01, digits: 2, contractSize: 100, tickValue: 1, maxLot: 50 });
    expect(input.identity).toMatchObject({
      assetClass: 'crypto',
      isCfd: true,
      currencyBase: 'XNO',
      currencyProfit: 'USD',
      currencyMargin: 'USD',
      description: 'Nano',
    });
    expect(input.aliases).toEqual(['NANO']);
    expect(input.provenance).toEqual({ source: 'user' });
  });

  it('reports every missing required key', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { digits: 2 })).toThrow(
      /Symbol definition "XNOUSD" is invalid: missing required keys: point, contract_size, lot_step, min_lot, max_lot, currency_profit/,
    );
  });

  it('rejects non-positive mechanics', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, point: 0 })).toThrow(/"point" must be a positive number/);
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, contract_size: -1 })).toThrow(
      /"contract_size" must be a positive number/,
    );
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, default_spread: -5 })).toThrow(
      /"default_spread" must be a number >= 0/,
    );
  });

  it('accepts a non-negative min_notional and rejects a negative one', () => {
    expect(validateSymbolDefinition('XNOUSD', { ...base, min_notional: 5 }).mechanics?.minNotional).toBe(5);
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, min_notional: -1 })).toThrow(
      /"min_notional" must be a number >= 0/,
    );
  });

  it('rejects bad digits, inverted lot bounds and off-step min_lot', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, digits: 2.5 })).toThrow(/"digits" must be an integer/);
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, digits: 9 })).toThrow(/"digits" must be an integer/);
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, min_lot: 60, max_lot: 50 })).toThrow(
      /"min_lot" \(60\) must not exceed "max_lot" \(50\)/,
    );
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, min_lot: 0.015, lot_step: 0.01 })).toThrow(
      /"min_lot" \(0\.015\) must be a multiple of "lot_step" \(0\.01\)/,
    );
  });

  it('rejects an unknown asset class but keeps an explicit "unknown"', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, asset_class: 'magic' })).toThrow(
      /unknown asset_class "magic"/,
    );
    expect(validateSymbolDefinition('XNOUSD', { ...base, asset_class: 'unknown' }).identity?.assetClass).toBe('unknown');
    expect(validateSymbolDefinition('XNOUSD', { ...base, asset_class: 'STOCKS' }).identity?.assetClass).toBe('equity');
  });

  it('rejects wrong-typed identity fields', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, is_cfd: 'yes' })).toThrow(/"is_cfd" must be true or false/);
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, currency_profit: '' })).toThrow(
      /"currency_profit" must be a non-empty currency code/,
    );
    expect(() => validateSymbolDefinition('XNOUSD', { ...base, aliases: [''] })).toThrow(
      /"aliases" must be an array of non-empty strings/,
    );
  });
});

describe('validateSymbolDefinition — based_on forks', () => {
  it('inherits every mechanics and identity field from a catalog symbol', () => {
    const input = validateSymbolDefinition('XNOUSD', { based_on: 'BTCUSD' });
    expect(input.mechanics).toEqual({
      point: 0.01, digits: 2, contractSize: 1, tickValue: 1,
      lotStep: 0.01, minLot: 0.01, maxLot: 10_000, minNotional: 0, defaultSpread: 2500,
    });
    expect(input.identity).toMatchObject({
      assetClass: 'crypto', isCfd: true,
      currencyBase: 'BTC', currencyQuote: 'USD', currencyProfit: 'USD', currencyMargin: 'USD',
    });
    expect(input.provenance).toEqual({ source: 'user', basedOn: 'BTCUSD' });
  });

  it('overrides only the fields the script states, including false and zero', () => {
    const input = validateSymbolDefinition('XNOUSD', {
      based_on: 'BTCUSD',
      contract_size: 50,
      is_cfd: false,
      default_spread: 0,
      description: 'Forked BTC',
    });
    expect(input.mechanics?.contractSize).toBe(50);
    expect(input.mechanics?.point).toBe(0.01); // inherited
    expect(input.mechanics?.defaultSpread).toBe(0);
    expect(input.identity?.isCfd).toBe(false);
    expect(input.identity?.assetClass).toBe('crypto'); // inherited
    expect(input.identity?.description).toBe('Forked BTC');
  });

  it('accepts a host-registered parent (the TEST fixture)', () => {
    const input = validateSymbolDefinition('FORKTEST', { based_on: 'TEST' });
    expect(input.provenance).toEqual({ source: 'user', basedOn: 'TEST' });
    expect(input.mechanics?.contractSize).toBe(1);
  });

  it('rejects an unknown parent', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { based_on: 'NOPE' })).toThrow(
      /"based_on" references "NOPE", which is not a known symbol/,
    );
  });

  it('rejects a non-string or empty based_on', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { based_on: 123 })).toThrow(
      /"based_on" must be a non-empty symbol name string/,
    );
    expect(() => validateSymbolDefinition('XNOUSD', { based_on: '  ' })).toThrow(
      /"based_on" must be a non-empty symbol name string/,
    );
  });

  it('validates the merged result, not just the overrides', () => {
    expect(() => validateSymbolDefinition('XNOUSD', { based_on: 'BTCUSD', min_lot: 60_000 })).toThrow(
      /"min_lot" \(60000\) must not exceed "max_lot" \(10000\)/,
    );
  });

  it('inherits and overrides min_notional through based_on', () => {
    expect(validateSymbolDefinition('WBTUSDT', { based_on: 'BTCUSDT' }).mechanics?.minNotional).toBe(5);
    expect(
      validateSymbolDefinition('WBTUSDT', { based_on: 'BTCUSDT', min_notional: 10 }).mechanics?.minNotional,
    ).toBe(10);
  });
});

describe('prepareSymbolDefinitions', () => {
  it('registers a script-defined symbol in the catalog', () => {
    const ast = parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });`);
    const registered = prepareSymbolDefinitions(ast);
    expect(registered).toEqual(['XNOUSD']);

    const resolved = resolveSymbol('xno/usd');
    expect(resolved.key).toBe('XNOUSD');
    expect(resolved.known).toBe(true);
    expect(resolved.mechanics.contractSize).toBe(100);
    expect(resolved.mechanics.maxLot).toBe(50);
    expect(resolved.identity.assetClass).toBe('crypto');
    expect(resolved.identity.isCfd).toBe(true);
    expect(resolved.identity.currencyBase).toBe('XNO');
    expect(resolved.provenance).toEqual({ source: 'user' });
  });

  it('clears the previous run\'s definitions but keeps host-layer fixtures', () => {
    prepareSymbolDefinitions(parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });`));
    expect(resolveSymbol('XNOUSD').known).toBe(true);

    prepareSymbolDefinitions(parseOk(`candles({ symbol: "XAUUSD" });`));
    expect(resolveSymbol('XNOUSD').known).toBe(false);
    expect(resolveSymbol('TEST').known).toBe(true); // host-layer fixture survives per-run reset
    expect(resolveSymbol('XAUUSD').known).toBe(true);
  });

  it('allows identical duplicate definitions and rejects conflicting ones', () => {
    const same = parseOk(`
      candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });
      candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });
    `);
    expect(prepareSymbolDefinitions(same)).toEqual(['XNOUSD']);

    const conflict = parseOk(`
      candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });
      candles({ symbol: "XNOUSD", instruments: { XNOUSD: {
        asset_class: "crypto", is_cfd: true,
        point: 0.01, digits: 2, contract_size: 500, tick_value: 1,
        lot_step: 0.01, min_lot: 0.01, max_lot: 50,
        currency_base: "XNO", currency_profit: "USD", currency_margin: "USD"
      } } });
    `);
    expect(() => prepareSymbolDefinitions(conflict)).toThrow(
      /Symbol "XNOUSD" is defined more than once in candles\(\{ instruments \}\) with different properties/,
    );
  });

  it('leaves the catalog untouched when any definition is invalid', () => {
    prepareSymbolDefinitions(parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });`));
    const bad = parseOk(`candles({ symbol: "BADUSD", instruments: { BADUSD: { point: -1 } } });`);
    expect(() => prepareSymbolDefinitions(bad)).toThrow(QuantScriptRuntimeError);
    // Validation fails before the script layer is reset: the previous run's
    // definition is still in place and the invalid one was never registered.
    expect(resolveSymbol('XNOUSD').known).toBe(true);
    expect(resolveSymbol('BADUSD').known).toBe(false);
  });

  it('registers a name-only fork with the parent mechanics', () => {
    const ast = parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: { based_on: "BTCUSD" } } });`);
    expect(prepareSymbolDefinitions(ast)).toEqual(['XNOUSD']);
    const resolved = resolveSymbol('XNOUSD');
    expect(resolved.known).toBe(true);
    expect(resolved.mechanics.contractSize).toBe(1);
    expect(resolved.mechanics.maxLot).toBe(10_000);
    expect(resolved.identity.assetClass).toBe('crypto');
    expect(resolved.provenance).toEqual({ source: 'user', basedOn: 'BTCUSD' });
  });

  it('rejects a fork of a sibling declared in the same script', () => {
    const ast = parseOk(`
      candles({ symbol: "AUSD", instruments: {
        AUSD: { based_on: "BUSD" },
        BUSD: ${XNO_DEF},
      } });
    `);
    expect(() => prepareSymbolDefinitions(ast)).toThrow(
      /"based_on" references "BUSD", which is not a known symbol/,
    );
  });

  it('rejects a fork of the previous run\'s script definition', () => {
    prepareSymbolDefinitions(parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });`));
    expect(resolveSymbol('XNOUSD').known).toBe(true);
    const next = parseOk(`candles({ symbol: "FORKUSD", instruments: { FORKUSD: { based_on: "XNOUSD" } } });`);
    expect(() => prepareSymbolDefinitions(next)).toThrow(
      /"based_on" references "XNOUSD", which is not a known symbol/,
    );
    // The failed prepare left the previous layer untouched.
    expect(resolveSymbol('XNOUSD').known).toBe(true);
    expect(resolveSymbol('FORKUSD').known).toBe(false);
  });

  it('leaves the catalog untouched when an invalid fork throws', () => {
    prepareSymbolDefinitions(parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });`));
    const bad = parseOk(`candles({ symbol: "FORKUSD", instruments: { FORKUSD: { based_on: "NOPE" } } });`);
    expect(() => prepareSymbolDefinitions(bad)).toThrow(QuantScriptRuntimeError);
    expect(resolveSymbol('XNOUSD').known).toBe(true);
    expect(resolveSymbol('FORKUSD').known).toBe(false);
  });
});

describe('assertRunSymbolsKnown', () => {
  it('passes a catalog symbol in backtest mode', () => {
    expect(() => assertRunSymbolsKnown({ mode: 'backtest', primarySymbol: 'XAUUSD' })).not.toThrow();
    expect(() => assertRunSymbolsKnown({ mode: 'backtest', primarySymbol: 'BTC/USD' })).not.toThrow();
  });

  it('refuses an unknown primary symbol with the full guidance message', () => {
    let caught: unknown;
    try {
      assertRunSymbolsKnown({ mode: 'backtest', primarySymbol: 'NOPE' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(QuantScriptUnknownSymbolError);
    const message = (caught as Error).message;
    expect(message).toContain('Unknown symbol "NOPE"');
    expect(message).toContain('Known symbols:');
    expect(message).toContain('XAUUSD');
    expect(message).toContain('instruments: { NOPE: {');
    expect(message).not.toContain('Did you mean');
  });

  it('suggests the closest catalog symbol for a near miss', () => {
    expect(() => assertRunSymbolsKnown({ mode: 'backtest', primarySymbol: 'XAUUS' })).toThrow(
      /Unknown symbol "XAUUS".*Did you mean "XAUUSD"\?/,
    );
  });

  it('skips indicator mode and data-feed symbols', () => {
    expect(() => assertRunSymbolsKnown({ mode: 'indicator', primarySymbol: 'NOPE' })).not.toThrow();
    expect(() => assertRunSymbolsKnown({ mode: 'backtest' })).not.toThrow();
  });

  it('checks venue aliases in live mode only', () => {
    expect(() => assertRunSymbolsKnown({ mode: 'backtest', primarySymbol: 'EURUSD', venueSymbols: ['NOPE'] })).not.toThrow();
    expect(() => assertRunSymbolsKnown({ mode: 'live', primarySymbol: 'EURUSD', venueSymbols: ['NOPE'] })).toThrow(
      QuantScriptUnknownSymbolError,
    );
    expect(() => assertRunSymbolsKnown({ mode: 'live', primarySymbol: 'EURUSD', venueSymbols: ['XAUUSD'] })).not.toThrow();
  });

  it('accepts a symbol declared in the same script', () => {
    const ast = parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: ${XNO_DEF} } });`);
    expect(prepareAndAssertRunSymbols(ast, { mode: 'backtest', primarySymbol: 'XNOUSD' })).toEqual(['XNOUSD']);
  });

  it('unknownSymbolMessage shows the script key spelling for mixed-case aliases', () => {
    expect(unknownSymbolMessage('nano/usd')).toContain('instruments: { NANOUSD: {');
  });
});
