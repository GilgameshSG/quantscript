import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import {
  extractBrokerConfigFromDecl,
  extractRiskConfig,
  extractModeConfig,
  extractSimEngineConfigFromBrokerDecl,
  mergeDataConfigs,
  extractDataConfig,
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
      broker(adapter: "demotrader.net", email: "user@example.com", password: "secret", token: "abc123", account_id: "acc1", position_type: "hedging");`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
    expect(config.password).toBe('secret');
    expect(config.token).toBe('abc123');
    expect(config.accountId).toBe('acc1');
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
