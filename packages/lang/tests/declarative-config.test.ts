import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import {
  extractBrokerConfigFromDecl,
  extractRiskConfig,
  extractModeConfig,
  extractSimEngineConfigFromBrokerDecl,
  mergeDataConfigs,
  extractDataConfig,
  extractTicksConfig,
  extractScriptName,
} from '../src/strategy-config.ts';

describe('broker() declaration', () => {
  it('parses broker() with adapter name', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net");`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.brokerDecls).toHaveLength(1);
    expect(ast!.brokerDecls[0].type).toBe('BrokerDeclaration');
  });

  it('extracts adapter from named arg', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.adapter).toBe('demotrader.net');
  });

  it('extracts all broker named args', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net", email: "user@example.com", password: "secret", token: "abc123", login: "500123", position_type: "hedging");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
    expect(config.password).toBe('secret');
    expect(config.token).toBe('abc123');
    expect(config.login).toBe('500123');
    expect(config.positionType).toBe('hedging');
  });

  it('handles broker() with only named args', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(email: "user@example.com", token: "abc123");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.email).toBe('user@example.com');
    expect(config.token).toBe('abc123');
    expect(config.adapter).toBeUndefined();
  });

  it('validates position_mode values', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "test", position_type: "netting");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.positionType).toBe('netting');
  });

  it('ignores invalid position_mode values', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "test", position_type: "invalid");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.positionType).toBe('any');
  });

  it('extracts allocated_capital from config object', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net", email: "user@example.com", password: "secret", config: { allocated_capital: 10000 });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.allocatedCapital).toBe(10000);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
  });

  it('allocatedCapital is undefined when config object not provided', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net", email: "user@example.com");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.allocatedCapital).toBeUndefined();
  });
});

describe('broker("sim") SimEngine config', () => {
  it('extracts initial_capital from object literal', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: { initial_capital: 100000 });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.initialCapital).toBe(100000);
  });

  it('extracts all SimEngine config fields', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: {
        initial_capital: 50000,
        fee_model: "percent",
        fee_percent: 0.05,
        slippage: 2,
        leverage: 100,
        currency: "EUR",
        execution_strategy: "bar-match-hedging"
      });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.initialCapital).toBe(50000);
    expect(config.executionOverrides).toMatchObject({ fee_model: 'percent', fee_percent: 0.05 });
    expect(config.slippage).toBe(2);
    expect(config.leverage).toBe(100);
    expect(config.currency).toBe('EUR');
    expect(config.executionStrategy).toBe('bar-match-hedging');
  });

  it('throws on removed legacy commission keys', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: { commission: 0.05, commission_type: "percent" });`;
    const { ast } = parse(source);
    expect(() => extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0])).toThrow(/was removed/);
  });

  it('extracts execution axis overrides', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: {
        execution_strategy: "bar-match-hedging",
        fill_model: "bar-close",
        fee_model: "per-lot",
        per_lot_fee: 3,
        margin_model: "simple",
        stop_out_level: 50
      });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionStrategy).toBe('bar-match-hedging');
    expect(config.executionOverrides?.fill_model).toBe('bar-close');
    expect(config.executionOverrides?.fee_model).toBe('per-lot');
    expect(config.executionOverrides?.per_lot_fee).toBe(3);
    expect(config.executionOverrides?.margin_model).toBe('simple');
    expect(config.executionOverrides?.stop_out_level).toBe(50);
  });

  it('rejects negative per_lot_fee', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: { fee_model: "per-lot", per_lot_fee: -3 });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionOverrides?.per_lot_fee).toBeUndefined();
  });

  it('extracts fill_timeframe for intrabar fill simulation', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: { fill_timeframe: "1m" });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.fillTimeframe).toBe('1m');
  });

  it('fillTimeframe is undefined when not declared', () => {
    const source = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: { initial_capital: 100000 });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.fillTimeframe).toBeUndefined();
  });

  it('returns empty config for broker without object literal', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net");`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.initialCapital).toBeUndefined();
    expect(config.executionStrategy).toBeUndefined();
  });
});

describe('risk() declaration', () => {
  it('parses risk() declaration', () => {
    const source = `candles(symbol: "BTCUSD");
      risk(max_position_pct: 20, daily_loss_limit: 3);`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.riskDecls).toHaveLength(1);
    expect(ast!.riskDecls[0].type).toBe('RiskDeclaration');
  });

  it('extracts risk config', () => {
    const source = `candles(symbol: "BTCUSD");
      risk(max_position_pct: 20, daily_loss_limit: 3, max_trades_per_day: 10);`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config?.maxPositionPct).toBe(20);
    expect(config?.dailyLossLimit).toBe(3);
    expect(config?.maxTradesPerDay).toBe(10);
  });

  it('extracts all risk fields', () => {
    const source = `candles(symbol: "BTCUSD");
      risk(
        max_order_qty: 100,
        max_daily_orders: 50,
        max_trades_per_day: 25,
        daily_loss_limit: 5,
        daily_profit_target: 10,
        weekly_loss_limit: 20,
        max_consecutive_losses: 3,
        max_positions: 5,
        max_loss_per_trade: 2,
        min_balance: 1000,
        min_equity: 5000,
        max_margin_pct: 80,
        max_position_pct: 25,
        kill_switch: true,
        required_currency: "USD",
        min_leverage: 10,
        required_position_type: "hedging"
      );`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config?.maxOrderQty).toBe(100);
    expect(config?.maxDailyOrders).toBe(50);
    expect(config?.maxTradesPerDay).toBe(25);
    expect(config?.dailyLossLimit).toBe(5);
    expect(config?.dailyProfitTarget).toBe(10);
    expect(config?.weeklyLossLimit).toBe(20);
    expect(config?.maxConsecutiveLosses).toBe(3);
    expect(config?.maxPositions).toBe(5);
    expect(config?.maxLossPerTrade).toBe(2);
    expect(config?.minBalance).toBe(1000);
    expect(config?.minEquity).toBe(5000);
    expect(config?.maxMarginPct).toBe(80);
    expect(config?.maxPositionPct).toBe(25);
    expect(config?.killSwitch).toBe(true);
    expect(config?.requiredCurrency).toBe('USD');
    expect(config?.minLeverage).toBe(10);
    expect(config?.requiredPositionType).toBe('hedging');
  });

  it('returns undefined for empty risk declarations', () => {
    const source = `candles(symbol: "BTCUSD");`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config).toBeUndefined();
  });

  it('returns undefined when risk() has no valid args', () => {
    const source = `candles(symbol: "BTCUSD"); risk();`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config).toBeUndefined();
  });
});

describe('mode() declaration', () => {
  it('parses mode() declaration', () => {
    const source = `candles(symbol: "BTCUSD");
      mode(mode_type: "live");`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.modeDecl).not.toBeNull();
    expect(ast!.modeDecl!.type).toBe('ModeDeclaration');
  });

  it('extracts mode from named arg', () => {
    const source = `candles(symbol: "BTCUSD");
      mode(mode_type: "backtest");`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
  });

  it('extracts mode with script name', () => {
    const source = `candles(symbol: "BTCUSD");
      mode(mode_type: "backtest", script_name: "My Strategy");`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
  });

  it('handles mode() with only mode name', () => {
    const source = `candles(symbol: "BTCUSD");
      mode(mode_type: "paper");`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('paper');
  });
});

describe('merge precedence', () => {
  it('declarations provide broker and mode config', () => {
    const source = `candles(symbol: "BTCUSD", resolution_type: "1m");
      broker(adapter: "demotrader.net", email: "decl@example.com");
      mode(mode_type: "live");`;
    const { ast } = parse(source);

    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);
    const brokerDeclConfig = ast!.brokerDecls?.length
      ? extractBrokerConfigFromDecl(ast!.brokerDecls[0])
      : undefined;
    const modeDeclConfig = ast!.modeDecl
      ? extractModeConfig(ast!.modeDecl)
      : undefined;

    const merged = mergeDataConfigs({}, dataDeclConfig, modeDeclConfig as any);

    // mode() config flows through mergeDataConfigs
    expect(merged.mode).toBe('live');
    // broker() config is extracted separately via extractBrokerConfigFromDecl
    expect(brokerDeclConfig!.adapter).toBe('demotrader.net');
    expect(brokerDeclConfig!.email).toBe('decl@example.com');
  });

  it('candles() overrides new declarations', () => {
    const source = `candles(symbol: "ETHUSD", resolution_type: "5m");
      mode(mode_type: "live");`;
    const { ast } = parse(source);

    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);
    const modeDeclConfig = ast!.modeDecl ? extractModeConfig(ast!.modeDecl) : undefined;

    const merged = mergeDataConfigs({}, dataDeclConfig, modeDeclConfig as any);

    // candles() should be preserved
    expect(merged.symbol).toBe('ETHUSD');
    expect(merged.timeframe).toBe('5m');
    // mode() should be preserved
    expect(merged.mode).toBe('live');
  });

  it('external (CLI) overrides all', () => {
    const source = `candles(symbol: "BTCUSD", resolution_type: "1m");
      mode("live");`;
    const { ast } = parse(source);

    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);
    const modeDeclConfig = ast!.modeDecl ? extractModeConfig(ast!.modeDecl) : undefined;

    const merged = mergeDataConfigs(
      { symbol: 'XAUUSD', timeframe: '1h' },
      dataDeclConfig,
      modeDeclConfig as any,
    );

    // External should override all
    expect(merged.symbol).toBe('XAUUSD');
    expect(merged.timeframe).toBe('1h');
  });

  it('works without declarations — only candles() data', () => {
    const source = `candles(symbol: "BTCUSD");`;
    const { ast } = parse(source);

    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);

    const merged = mergeDataConfigs({}, dataDeclConfig, undefined);

    expect(merged.symbol).toBe('BTCUSD');
  });
});

// ── Object-Parameter Syntax ─────────────────────────────────────────────────────
// All top-level declarations also accept a single object-literal argument
// (valid JS syntax) in addition to the legacy named-arg syntax.

describe('object-parameter syntax', () => {
  it('candles() accepts object syntax', () => {
    const source = `candles({ symbol: "BTCUSD", resolution_type: "5m", bars: 300, adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('5m');
    expect(config.bars).toBe(300);
    expect(config.provider).toBe('demotrader.net');
  });

  it('candles() object syntax produces same result as named-arg syntax', () => {
    const namedArg = `candles(symbol: "BTCUSD", resolution_type: "5m", bars: 300, adapter: "demotrader.net");`;
    const objectSyntax = `candles({ symbol: "BTCUSD", resolution_type: "5m", bars: 300, adapter: "demotrader.net" });`;
    const namedConfig = extractDataConfig(parse(namedArg).ast!.candlesDecls);
    const objectConfig = extractDataConfig(parse(objectSyntax).ast!.candlesDecls);
    expect(objectConfig).toEqual(namedConfig);
  });

  it('broker() accepts object syntax', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", email: "user@example.com", password: "secret", position_type: "hedging" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
    expect(config.password).toBe('secret');
    expect(config.positionType).toBe('hedging');
  });

  it('broker() object syntax with nested config', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "sim", config: { initial_capital: 100000, spread: 25, candle_price: "mid" } });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const brokerConfig = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(brokerConfig.adapter).toBe('sim');
    const simConfig = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(simConfig.initialCapital).toBe(100000);
    expect(simConfig.spread).toBe(25);
    expect(simConfig.candlePrice).toBe('mid');
  });

  it('broker() object syntax with allocated_capital', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", email: "user@example.com", config: { allocated_capital: 10000 } });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.allocatedCapital).toBe(10000);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
  });

  it('broker() object syntax produces same result as named-arg syntax', () => {
    const namedArg = `candles(symbol: "BTCUSD");
      broker(adapter: "demotrader.net", email: "user@example.com", config: { allocated_capital: 10000 });`;
    const objectSyntax = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", email: "user@example.com", config: { allocated_capital: 10000 } });`;
    const namedConfig = extractBrokerConfigFromDecl(parse(namedArg).ast!.brokerDecls[0]);
    const objectConfig = extractBrokerConfigFromDecl(parse(objectSyntax).ast!.brokerDecls[0]);
    expect(objectConfig).toEqual(namedConfig);
  });

  it('risk() accepts object syntax', () => {
    const source = `candles({ symbol: "BTCUSD" });
      risk({ max_order_qty: 100, daily_loss_limit: 5, max_positions: 10 });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config).toBeDefined();
    expect(config!.maxOrderQty).toBe(100);
    expect(config!.dailyLossLimit).toBe(5);
    expect(config!.maxPositions).toBe(10);
  });

  it('risk() object syntax produces same result as named-arg syntax', () => {
    const namedArg = `candles(symbol: "BTCUSD");
      risk(max_order_qty: 100, daily_loss_limit: 5, kill_switch: true);`;
    const objectSyntax = `candles({ symbol: "BTCUSD" });
      risk({ max_order_qty: 100, daily_loss_limit: 5, kill_switch: true });`;
    const namedConfig = extractRiskConfig(parse(namedArg).ast!.riskDecls);
    const objectConfig = extractRiskConfig(parse(objectSyntax).ast!.riskDecls);
    expect(objectConfig).toEqual(namedConfig);
  });

  it('mode() accepts object syntax with type field', () => {
    const source = `mode({ type: "backtest" });
      candles({ symbol: "BTCUSD" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
  });

  it('mode() object syntax with name field', () => {
    const source = `mode({ type: "backtest", name: "My Strategy" });
      candles({ symbol: "BTCUSD" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
    const name = extractScriptName(ast!.modeDecl!);
    expect(name).toBe('My Strategy');
  });

  it('ticks() accepts object syntax', () => {
    const source = `candles({ symbol: "BTCUSD" });
      ticks({ symbols: ["BTCUSD", "ETHUSD"], adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config).toBeDefined();
    expect(config!.symbols).toEqual(['BTCUSD', 'ETHUSD']);
    expect(config!.provider).toBe('demotrader.net');
  });

  it('ticks() object syntax with single symbol', () => {
    const source = `candles({ symbol: "BTCUSD" });
      ticks({ symbol: "EURUSD", adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractTicksConfig(ast!.ticksDecls);
    expect(config).toBeDefined();
    expect(config!.symbols).toEqual(['EURUSD']);
  });

  it('SimEngine config from object-syntax broker matches named-arg', () => {
    const namedArg = `candles(symbol: "BTCUSD");
      mode("backtest");
      broker(adapter: "sim", config: {
        initial_capital: 50000,
        fee_model: "percent",
        fee_percent: 0.05,
        slippage: 2,
        leverage: 100,
        currency: "EUR",
        execution_strategy: "bar-match-hedging"
      });`;
    const objectSyntax = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: {
        initial_capital: 50000,
        fee_model: "percent",
        fee_percent: 0.05,
        slippage: 2,
        leverage: 100,
        currency: "EUR",
        execution_strategy: "bar-match-hedging"
      } });`;
    const namedConfig = extractSimEngineConfigFromBrokerDecl(parse(namedArg).ast!.brokerDecls[0]);
    const objectConfig = extractSimEngineConfigFromBrokerDecl(parse(objectSyntax).ast!.brokerDecls[0]);
    expect(objectConfig).toEqual(namedConfig);
  });

  it('object-syntax broker throws on removed legacy commission keys', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { commission: 0.05 } });`;
    const { ast } = parse(source);
    expect(() => extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0])).toThrow(/was removed/);
  });

  it('mode() accepts "mode" as alias for mode_type', () => {
    const source = `mode({ mode: "backtest", script_name: "the script name" });
      candles({ symbol: "BTCUSD" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
    const name = extractScriptName(ast!.modeDecl!);
    expect(name).toBe('the script name');
  });

  it('candles() accepts "resolution" as alias for resolution_type', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "5m", bars: 300 });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('5m');
    expect(config.bars).toBe(300);
  });

  it('"resolution" alias produces same result as resolution_type', () => {
    const withAlias = `candles({ symbol: "BTCUSD", resolution: "5m", bars: 300 });`;
    const canonical = `candles({ symbol: "BTCUSD", resolution_type: "5m", bars: 300 });`;
    const aliasConfig = extractDataConfig(parse(withAlias).ast!.candlesDecls);
    const canonConfig = extractDataConfig(parse(canonical).ast!.candlesDecls);
    expect(aliasConfig).toEqual(canonConfig);
  });

  it('broker() accepts "position_mode" as canonical name for hedging/netting', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", position_mode: "hedging" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.positionType).toBe('hedging');
  });

  it('broker() legacy "position_type" still works via alias', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", position_type: "netting" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.positionType).toBe('netting');
  });

  it('"position_mode" and "position_type" produce identical results', () => {
    const canonical = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "test", position_mode: "hedging" });`;
    const legacy = `candles(symbol: "BTCUSD");
      broker(adapter: "test", position_type: "hedging");`;
    const canonConfig = extractBrokerConfigFromDecl(parse(canonical).ast!.brokerDecls[0]);
    const legacyConfig = extractBrokerConfigFromDecl(parse(legacy).ast!.brokerDecls[0]);
    expect(canonConfig).toEqual(legacyConfig);
  });

  it('risk() accepts "required_position_mode" as canonical name', () => {
    const source = `candles({ symbol: "BTCUSD" });
      risk({ required_position_mode: "hedging" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config).toBeDefined();
    expect(config!.requiredPositionType).toBe('hedging');
  });

  it('mode() canonical field is "mode" (not "mode_type")', () => {
    const source = `mode({ mode: "live" });
      candles({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('live');
  });

  it('mode() legacy "mode_type" still works via alias', () => {
    const source = `mode({ mode_type: "backtest" });
      candles({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
  });

  it('mode() legacy "type" still works via alias', () => {
    const source = `mode({ type: "indicator" });
      candles({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('indicator');
  });
});

// ── Deprecation Warnings ────────────────────────────────────────────────────────

describe('deprecation warnings for named-arg syntax', () => {
  it('named-arg candles() emits deprecation warning', () => {
    const source = `candles(symbol: "BTCUSD");`;
    const { warnings } = parse(source);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('[DEPRECATION]');
    expect(warnings[0]).toContain('candles()');
  });

  it('object-syntax candles() does NOT emit deprecation warning', () => {
    const source = `candles({ symbol: "BTCUSD" });`;
    const { warnings } = parse(source);
    expect(warnings).toHaveLength(0);
  });

  it('named-arg broker() emits deprecation warning', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker(adapter: "sim");`;
    const { warnings } = parse(source);
    expect(warnings.some(w => w.includes('broker()'))).toBe(true);
  });

  it('object-syntax broker() does NOT emit deprecation warning', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "sim" });`;
    const { warnings } = parse(source);
    expect(warnings).toHaveLength(0);
  });

  it('named-arg risk() emits deprecation warning', () => {
    const source = `candles({ symbol: "BTCUSD" });
      risk(max_order_qty: 100);`;
    const { warnings } = parse(source);
    expect(warnings.some(w => w.includes('risk()'))).toBe(true);
  });

  it('named-arg mode() emits deprecation warning', () => {
    const source = `mode(mode_type: "backtest");
      candles({ symbol: "BTCUSD" });`;
    const { warnings } = parse(source);
    expect(warnings.some(w => w.includes('mode()'))).toBe(true);
  });

  it('positional mode() does NOT emit deprecation warning', () => {
    const source = `mode("backtest");
      candles({ symbol: "BTCUSD" });`;
    const { warnings } = parse(source);
    expect(warnings).toHaveLength(0);
  });

  it('multiple named-arg declarations emit multiple warnings', () => {
    const source = `candles(symbol: "BTCUSD");
      broker(adapter: "sim");
      risk(max_order_qty: 100);`;
    const { warnings } = parse(source);
    expect(warnings).toHaveLength(3);
  });

  it('parse() return includes warnings field', () => {
    const source = `candles({ symbol: "BTCUSD" });`;
    const result = parse(source);
    expect(result).toHaveProperty('warnings');
    expect(result.warnings).toEqual([]);
  });
});
