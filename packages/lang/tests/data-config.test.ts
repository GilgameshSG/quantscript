import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import { extractDataConfig, extractTicksConfig, mergeDataConfigs } from '../src/strategy-config.ts';
import type { AST } from '../src/index.ts';

describe('extractDataConfig', () => {
  it('returns empty config for no data declarations', () => {
    const result = extractDataConfig([]);
    expect(result).toEqual({});
  });

  it('extracts symbol from object syntax', () => {
    const { ast } = parse('candles({ symbol: "BTCUSD" });');
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
  });

  it('extracts all fields from object syntax', () => {
    const source = `candles({ symbol: "ETHUSD", resolution: "5m", bars: 250, from: 1700000000, to: 1700100000, adapter: "csv" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('ETHUSD');
    expect(config.timeframe).toBe('5m');
    expect(config.bars).toBe(250);
    expect(config.from).toBe(1700000000);
    expect(config.to).toBe(1700100000);
    expect(config.provider).toBe('csv');
  });

  it('uses first candles() when multiple exist', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "1m" });
      candles({ symbol: "ETHUSD", resolution: "5m" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('1m');
  });

  it('extracts the per-broker symbols map without disturbing symbol/adapter', () => {
    const source = `candles({ symbol: "XAUUSD", resolution: "5m", adapter: "demotrader.net", symbols: { "demotrader.net": "XAUUSD", "mintmarkets.mu": "GOLD" } });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('XAUUSD');
    expect(config.provider).toBe('demotrader.net');
    expect(config.symbols).toEqual({ 'demotrader.net': 'XAUUSD', 'mintmarkets.mu': 'GOLD' });
  });

  it('drops non-string and empty entries from the symbols map (lenient extraction)', () => {
    const source = `candles({ symbol: "XAUUSD", symbols: { "demotrader.net": "XAUUSD", "mintmarkets.mu": "", "mintcfd.com": 42 } });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbols).toEqual({ 'demotrader.net': 'XAUUSD' });
  });

  it('ignores a non-object symbols value', () => {
    const source = `candles({ symbol: "XAUUSD", symbols: ["XAUUSD"] });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbols).toBeUndefined();
    expect(config.symbol).toBe('XAUUSD');
  });

  it('leaves symbols undefined for legacy scripts without a map', () => {
    const { ast } = parse('candles({ symbol: "BTCUSD", resolution: "5m" });');
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbols).toBeUndefined();
  });

  it('handles minimal candles() with only symbol', () => {
    const { ast } = parse('candles({ symbol: "XAUUSD" });');
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('XAUUSD');
    expect(config.timeframe).toBeUndefined();
    expect(config.bars).toBeUndefined();
  });

  it('extracts stream parameter from candles()', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "1m", stream: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('1m');
    expect(config.stream).toBe('demotrader.net');
  });

  it('extracts stream parameter alongside adapter', () => {
    const source = `candles({ symbol: "ETHUSD", adapter: "demotrader.net", stream: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.provider).toBe('demotrader.net');
    expect(config.stream).toBe('demotrader.net');
  });

  it('extracts poll parameter from candles()', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "5m", poll: 300 });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.timeframe).toBe('5m');
    expect(config.poll).toBe(300);
  });

  it('extracts poll alongside stream and adapter', () => {
    const source = `candles({ symbol: "ETHUSD", adapter: "demotrader.net", stream: "demotrader.net", poll: 120 });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.provider).toBe('demotrader.net');
    expect(config.stream).toBe('demotrader.net');
    expect(config.poll).toBe(120);
  });

  it('extracts file parameter for csv adapter', () => {
    const source = `candles({ adapter: "csv", file: "./data/BTCUSD_1h.csv" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.provider).toBe('csv');
    expect(config.file).toBe('./data/BTCUSD_1h.csv');
    expect(config.symbol).toBeUndefined();
    expect(config.timeframe).toBeUndefined();
  });

  it('extracts fill_file parameter alongside file', () => {
    const source = `candles({ adapter: "csv", file: "./BTCUSD_1h.csv", fill_file: "./BTCUSD_1m.csv" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.file).toBe('./BTCUSD_1h.csv');
    expect(config.fillFile).toBe('./BTCUSD_1m.csv');
  });

  it('extracts file alongside symbol/timeframe overrides and windowing', () => {
    const source = `candles({ adapter: "csv", file: "./data.csv", symbol: "BTCUSD", resolution: "1h", bars: 100, from_timestamp: 1700000000, to_timestamp: 1700100000 });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.provider).toBe('csv');
    expect(config.file).toBe('./data.csv');
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('1h');
    expect(config.bars).toBe(100);
    expect(config.from).toBe(1700000000);
    expect(config.to).toBe(1700100000);
  });

  it('recognizes timeframe as alias for resolution in object syntax', () => {
    const source = `candles({ adapter: "demotrader.net", symbol: "BTCUSD", timeframe: "5m", bars: 300 });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('5m');
    expect(config.bars).toBe(300);
    expect(config.provider).toBe('demotrader.net');
  });

  it('recognizes timeframe as alias for resolution in object syntax', () => {
    const source = `candles({ symbol: "ETHUSD", timeframe: "1h", bars: 100, adapter: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('ETHUSD');
    expect(config.timeframe).toBe('1h');
    expect(config.bars).toBe(100);
  });
});

describe('mergeDataConfigs', () => {
  it('external overrides dataDecl', () => {
    const external = { symbol: 'EXTERNAL' };
    const dataDecl = { symbol: 'DATDECL', timeframe: '5m' };

    const merged = mergeDataConfigs(external, dataDecl, undefined);
    expect(merged.symbol).toBe('EXTERNAL');     // external wins
    expect(merged.timeframe).toBe('5m');         // dataDecl wins
  });

  it('undefined values in external do not override lower priority', () => {
    const external = { symbol: undefined };
    const dataDecl = { symbol: 'FROM_DATA' };

    const merged = mergeDataConfigs(external, dataDecl, undefined);
    expect(merged.symbol).toBe('FROM_DATA');
  });

  it('returns empty when all sources are empty', () => {
    const merged = mergeDataConfigs({}, {}, undefined);
    expect(merged.symbol).toBeUndefined();
  });

  it('stream follows precedence: external > dataDecl', () => {
    const external = { stream: 'override-stream' };
    const dataDecl = { stream: 'data-stream' };

    expect(mergeDataConfigs(external, dataDecl, undefined).stream).toBe('override-stream');
    expect(mergeDataConfigs({}, dataDecl, undefined).stream).toBe('data-stream');
  });
});

describe('end-to-end: parse → extract → merge', () => {
  it('full pipeline with candles()', () => {
    const source = `
      candles({ symbol: "BTCUSD", resolution: "5m", bars: 120 });
      let x = 1;
    `;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);

    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);
    expect(dataDeclConfig.symbol).toBe('BTCUSD');
    expect(dataDeclConfig.timeframe).toBe('5m');
    expect(dataDeclConfig.bars).toBe(120);

    const merged = mergeDataConfigs({}, dataDeclConfig, undefined);
    expect(merged.symbol).toBe('BTCUSD');
    expect(merged.timeframe).toBe('5m');
    expect(merged.bars).toBe(120);
  });

  it('CLI override beats candles() declaration', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "1m" });`;
    const { ast } = parse(source);
    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);

    const merged = mergeDataConfigs(
      { symbol: 'ETHUSD', timeframe: '5m' },  // CLI flags
      dataDeclConfig,
      undefined,
    );
    expect(merged.symbol).toBe('ETHUSD');       // CLI wins
    expect(merged.timeframe).toBe('5m');         // CLI wins
  });
});

// ── extractTicksConfig tests ─────────────────────────────────────────────────

describe('extractTicksConfig', () => {
  it('returns undefined for no ticks declarations', () => {
    const result = extractTicksConfig([]);
    expect(result).toBeUndefined();
  });

  it('extracts single symbol from string named arg', () => {
    const source = `ticks({ symbol: "BTCUSD", adapter: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config).toBeDefined();
    expect(config!.symbols).toEqual(['BTCUSD']);
    expect(config!.provider).toBe('demotrader.net');
  });

  it('extracts multiple symbols from array named arg', () => {
    const source = `ticks({ symbols: ["BTCUSD", "ETHUSD", "XAUUSD"], adapter: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config).toBeDefined();
    expect(config!.symbols).toEqual(['BTCUSD', 'ETHUSD', 'XAUUSD']);
    expect(config!.provider).toBe('demotrader.net');
  });

  it('returns undefined when adapter is missing', () => {
    const source = `ticks({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config).toBeUndefined();
  });

  it('returns undefined when symbols are missing', () => {
    const source = `ticks({ adapter: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config).toBeUndefined();
  });

  it('uses first ticks() when multiple exist', () => {
    const source = `
      ticks({ symbol: "BTCUSD", adapter: "demotrader.net" });
      ticks({ symbol: "ETHUSD", adapter: "demotrader.net" });
    `;
    const { ast } = parse(source);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config!.symbols).toEqual(['BTCUSD']);
    expect(config!.provider).toBe('demotrader.net');
  });

  it('works alongside candles() declarations', () => {
    const source = `
      candles({ symbol: "BTCUSD", resolution: "5m", bars: 200, adapter: "demotrader.net" });
      ticks({ symbols: ["BTCUSD", "ETHUSD"], adapter: "demotrader.net" });
    `;
    const { ast } = parse(source);
    const dataConfig = extractDataConfig(ast!.candlesDecls);
    const ticksConfig = extractTicksConfig(ast!.ticksDecls);
    expect(dataConfig.symbol).toBe('BTCUSD');
    expect(dataConfig.timeframe).toBe('5m');
    expect(ticksConfig!.symbols).toEqual(['BTCUSD', 'ETHUSD']);
    expect(ticksConfig!.provider).toBe('demotrader.net');
  });
});
