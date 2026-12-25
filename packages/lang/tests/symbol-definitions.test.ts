import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import {
  extractDataConfig,
  extractInstrumentDeclarations,
  symbolDefKeyError,
  symbolSessionKeyError,
  symbolSessionDayKeyError,
  symbolSessionIntervalKeyError,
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

  it('accepts a well-formed sessions block without parse errors', () => {
    parseOk(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: {
      point: 0.01, digits: 2, contract_size: 100, lot_step: 0.01, min_lot: 0.01, max_lot: 50,
      currency_profit: "USD",
      sessions: {
        timezone_offset: "+02:00",
        quotes: { mon: [{ start: "01:00", end: "23:00" }], sat: [] },
        tradable: { mon: [{ start: "01:05", end: "22:55" }] },
      },
    } } });`);
  });

  it('rejects a misspelled definition key with a suggestion', () => {
    const { errors } = parse(`candles({ symbol: "XNOUSD", instruments: { XNOUSD: { contract_sizee: 100 } } });`);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('Unknown symbol definition key "contract_sizee"'))).toBe(true);
    expect(errors.some((e) => e.includes('did you mean "contract_size"'))).toBe(true);
  });

  it('rejects a misspelled sessions key with a suggestion', () => {
    const { errors } = parse(
      `candles({ symbol: "XNOUSD", instruments: { XNOUSD: { point: 0.01, sessions: { timezone_offset: "+02:00", quote: { mon: [] } } } } });`,
    );
    expect(errors.some((e) => e.includes('Unknown sessions key "quote"'))).toBe(true);
    expect(errors.some((e) => e.includes('did you mean "quotes"'))).toBe(true);
  });

  it('rejects a misspelled session day key with a suggestion', () => {
    const { errors } = parse(
      `candles({ symbol: "XNOUSD", instruments: { XNOUSD: { point: 0.01, sessions: { timezone_offset: "+02:00", quotes: { mond: [] } } } } });`,
    );
    expect(errors.some((e) => e.includes('Unknown session day key "mond"'))).toBe(true);
    expect(errors.some((e) => e.includes('did you mean "mon"'))).toBe(true);
  });

  it('rejects a misspelled session interval key with a suggestion', () => {
    const { errors } = parse(
      `candles({ symbol: "XNOUSD", instruments: { XNOUSD: { point: 0.01, sessions: { timezone_offset: "+02:00", quotes: { mon: [{ start: "01:00", end: "23:00", endd: "x" }] } } } } });`,
    );
    expect(errors.some((e) => e.includes('Unknown session interval key "endd"'))).toBe(true);
    expect(errors.some((e) => e.includes('did you mean "end"'))).toBe(true);
  });

  it('lists the accepted keys when there is no close suggestion', () => {
    expect(symbolDefKeyError('zzzzzzzz')).toContain('known keys:');
    expect(symbolDefKeyError('point')).toBeNull();
    expect(symbolSessionKeyError('quotes')).toBeNull();
    expect(symbolSessionDayKeyError('mon')).toBeNull();
    expect(symbolSessionIntervalKeyError('start')).toBeNull();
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

  it('omitted tradable schedule defaults to the quotes schedule', () => {
    const input = validateSymbolDefinition('XNOUSD', {
      ...base,
      sessions: {
        timezone_offset: '+02:00',
        quotes: { mon: [{ start: '01:00', end: '23:00' }] },
      },
    });
    expect(input.sessions?.quotes?.mon).toEqual([{ start: '01:00', end: '23:00' }]);
    expect(input.sessions?.quotes?.sun).toEqual([]);
    expect(input.sessions?.tradable).toEqual(input.sessions?.quotes);
  });

  it('tradable schedule may be shorter than quotes', () => {
    const input = validateSymbolDefinition('XNOUSD', {
      ...base,
      sessions: {
        timezone_offset: '-05:00',
        quotes: { mon: [{ start: '00:00', end: '24:00' }] },
        tradable: { mon: [{ start: '09:30', end: '16:00' }] },
      },
    });
    expect(input.sessions?.tradable?.mon).toEqual([{ start: '09:30', end: '16:00' }]);
    expect(input.sessions?.quotes?.timeZoneOffset).toBe('-05:00');
  });

  it('rejects malformed sessions blocks', () => {
    const withSessions = (sessions: unknown) => () =>
      validateSymbolDefinition('XNOUSD', { ...base, sessions });

    expect(withSessions({ timezone_offset: '02:00', quotes: { mon: [] } })).toThrow(
      /"sessions\.timezone_offset" must be a UTC offset/,
    );
    expect(withSessions({ timezone_offset: '+02:00' })).toThrow(/"sessions" needs at least one of "quotes" or "tradable"/);
    expect(
      withSessions({ timezone_offset: '+02:00', quotes: { mon: [{ start: '23:00', end: '01:00' }] } }),
    ).toThrow(/must end after it starts/);
    expect(
      withSessions({ timezone_offset: '+02:00', quotes: { mon: [{ start: '9am', end: '17:00' }] } }),
    ).toThrow(/needs start and end as "HH:MM"/);
    expect(
      withSessions({ timezone_offset: '+02:00', quotes: { funday: [] } }),
    ).toThrow(/Unknown session day key "funday"/);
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
