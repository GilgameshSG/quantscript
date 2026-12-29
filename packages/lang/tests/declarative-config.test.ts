import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';
import {
  extractBrokerConfigFromDecl,
  extractRiskConfig,
  extractModeConfig,
  extractSimEngineConfigFromBrokerDecl,
  simEngineConfigFromObject,
  mergeDataConfigs,
  extractDataConfig,
  extractTicksConfig,
  extractScriptName,
} from '../src/strategy-config.ts';

describe('broker() declaration', () => {
  it('parses broker() with adapter name', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.brokerDecls).toHaveLength(1);
    expect(ast!.brokerDecls[0].type).toBe('BrokerDeclaration');
  });

  it('extracts adapter from an object literal', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.adapter).toBe('demotrader.net');
  });

  it('extracts all broker fields from one object literal', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", email: "user@example.com", password: "secret", token: "abc123", login: "500123", position_type: "hedging" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
    expect(config.password).toBe('secret');
    expect(config.token).toBe('abc123');
    expect(config.login).toBe('500123');
    expect(config.positionType).toBe('hedging');
  });

  it('handles broker() with only credentials', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ email: "user@example.com", token: "abc123" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.email).toBe('user@example.com');
    expect(config.token).toBe('abc123');
    expect(config.adapter).toBeUndefined();
  });

  // ── identifierKind + identifier ──────────────────────────────────────────────
  // The extraction switch drops any key it has no case for, without an error. A
  // missing case here would look like a working declaration whose credential the
  // gateway never receives, so both keys are pinned.

  it('extracts a mobile identifier with its kind', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", identifierKind: "mobile", identifier: "+6581234567", password: "secret", login: "500123" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.identifierKind).toBe('mobile');
    expect(config.identifier).toBe('+6581234567');
    expect(config.email).toBeUndefined();
    expect(config.hasCredentials).toBe(true);
    expect(config.hasAuthSecret).toBe(true);
  });

  it('extracts an email identifier with its kind', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ identifierKind: "email", identifier: "user@example.com", password: "secret" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.identifierKind).toBe('email');
    expect(config.identifier).toBe('user@example.com');
  });

  it('drops an unknown identifier kind rather than passing it to a gateway', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ identifierKind: "username", identifier: "trader1", password: "secret" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.identifierKind).toBeUndefined();
    // The value survives, so the pair is refused rather than the run silently
    // connecting as some other account.
    expect(config.identifier).toBe('trader1');
  });

  it('counts an identifier as naming an account, but not as a secret', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ identifierKind: "mobile", identifier: "+6581234567" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.hasCredentials).toBe(true);
    expect(config.hasAuthSecret).toBe(false);
  });

  it('still extracts the legacy email field on its own', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ email: "user@example.com", password: "secret" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.email).toBe('user@example.com');
    expect(config.identifier).toBeUndefined();
    expect(config.identifierKind).toBeUndefined();
  });

  it('validates position_mode values', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "test", position_type: "netting" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.positionType).toBe('netting');
  });

  it('ignores invalid position_mode values', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "test", position_type: "invalid" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.positionType).toBe('any');
  });

  it('extracts allocated_capital from config object', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", email: "user@example.com", password: "secret", config: { allocated_capital: 10000 } });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.allocatedCapital).toBe(10000);
    expect(config.adapter).toBe('demotrader.net');
    expect(config.email).toBe('user@example.com');
  });

  it('allocatedCapital is undefined when config object not provided', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net", email: "user@example.com" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.allocatedCapital).toBeUndefined();
  });

  // ── inline exchange credential ───────────────────────────────────────────────
  // A multi-venue gateway takes the venue credential at login, so the script
  // declares it inline. Every field must survive extraction — a dropped one
  // would look like a working declaration the gateway then refuses.

  it('extracts an inline exchange credential with its secret fields', () => {
    const source = `broker({ adapter: "test-gateway", exchange: "okx", accountKind: "paper", apiKey: "k", apiSecret: "s", passphrase: "p", hostname: "my.okx.com" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.exchange).toBe('okx');
    expect(config.accountKind).toBe('paper');
    expect(config.apiKey).toBe('k');
    expect(config.apiSecret).toBe('s');
    expect(config.passphrase).toBe('p');
    expect(config.hostname).toBe('my.okx.com');
    expect(config.hasCredentials).toBe(true);
    expect(config.hasAuthSecret).toBe(true);
  });

  it('drops an unknown accountKind so the gateway refuses rather than guesses', () => {
    const source = `broker({ exchange: "okx", accountKind: "demo", apiKey: "k", apiSecret: "s" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.accountKind).toBeUndefined();
    expect(config.apiKey).toBe('k');
    expect(config.apiSecret).toBe('s');
  });

  it('counts apiSecret alone as an auth secret', () => {
    const source = `broker({ exchange: "okx", accountKind: "real", apiSecret: "s" });`;
    const { ast } = parse(source);
    const config = extractBrokerConfigFromDecl(ast!.brokerDecls[0]);
    expect(config.hasCredentials).toBe(true);
    expect(config.hasAuthSecret).toBe(true);
  });
});

describe('broker("sim") SimEngine config', () => {
  it('extracts initial_capital from object literal', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { initial_capital: 100000 } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.initialCapital).toBe(100000);
  });

  it('extracts all SimEngine config fields', () => {
    const source = `candles({ symbol: "BTCUSD" });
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
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { commission: 0.05, commission_type: "percent" } });`;
    const { ast } = parse(source);
    expect(() => extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0])).toThrow(/was removed/);
  });

  it('extracts execution axis overrides', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: {
        execution_strategy: "bar-match-hedging",
        fill_model: "bar-close",
        fee_model: "per-lot",
        per_lot_fee: 3,
        margin_model: "simple",
        stop_out_level: 50
      } });`;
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
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { fee_model: "per-lot", per_lot_fee: -3 } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionOverrides?.per_lot_fee).toBeUndefined();
  });

  it('extracts fill_timeframe for intrabar fill simulation', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { fill_timeframe: "1m" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.fillTimeframe).toBe('1m');
  });

  it('fillTimeframe is undefined when not declared', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { initial_capital: 100000 } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.fillTimeframe).toBeUndefined();
  });

  it('returns empty config for broker without object literal', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "demotrader.net" });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.initialCapital).toBeUndefined();
    expect(config.executionStrategy).toBeUndefined();
  });

  it('rejects an unknown config key at parse time with a did-you-mean hint', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: {
        initial_capital: 10000,
        fee_model: "per-lot",
        per_lot_fee: 7,
        swap_model: "interest",
        swap_long: -10,
        swap_short: -10
      } });`;
    const { ast, errors } = parse(source);
    expect(ast).not.toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Unknown broker config key "swap_model"');
    expect(errors[0]).toContain('did you mean "swap_mode"');
  });

  it('accepts swap_mode and maps it to the SimEngine config', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: {
        initial_capital: 10000,
        swap_mode: "interest",
        swap_long: -10,
        swap_short: -10
      } });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.swapMode).toBe('interest');
    expect(config.swapLong).toBe(-10);
    expect(config.swapShort).toBe(-10);
  });

  it('rejects an unknown config key in a plain object with a did-you-mean hint', () => {
    expect(() =>
      simEngineConfigFromObject({ initial_capital: 10000, swap_model: 'interest' }),
    ).toThrow(/Unknown broker config key "swap_model".*did you mean "swap_mode"/);
  });

  it('accepts allocated_capital in a plain config object', () => {
    expect(simEngineConfigFromObject({ allocated_capital: 5000 })).toEqual({});
  });

  it('accepts bar-wake-hedging as an execution_strategy', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { execution_strategy: "bar-wake-hedging" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionStrategy).toBe('bar-wake-hedging');
  });

  it('maps config position_model to the position axis override', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { position_model: "netting" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionOverrides?.position_model).toBe('netting');
  });

  it('silently drops unknown position_model and execution_strategy values', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", config: { position_model: "bogus", execution_strategy: "bogus" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionOverrides?.position_model).toBeUndefined();
    expect(config.executionStrategy).toBeUndefined();
  });

  it('maps top-level position_mode hedging/netting to the sim position axis', () => {
    for (const mode of ['hedging', 'netting'] as const) {
      const source = `candles({ symbol: "BTCUSD" });
        mode({ type: "backtest" });
        broker({ adapter: "sim", position_mode: "${mode}" });`;
      const { ast } = parse(source);
      const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
      expect(config.executionOverrides?.position_model).toBe(mode);
    }
  });

  it('position_mode any leaves the position axis unset', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", position_mode: "any" });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionOverrides?.position_model).toBeUndefined();
  });

  it('an explicit config position_model wins over top-level position_mode', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ type: "backtest" });
      broker({ adapter: "sim", position_mode: "netting", config: { position_model: "hedging" } });`;
    const { ast } = parse(source);
    const config = extractSimEngineConfigFromBrokerDecl(ast!.brokerDecls[0]);
    expect(config.executionOverrides?.position_model).toBe('hedging');
  });
});

describe('risk() declaration', () => {
  it('parses risk() declaration', () => {
    const source = `candles({ symbol: "BTCUSD" });
      risk({ max_position_pct: 20, daily_loss_limit: 3 });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.riskDecls).toHaveLength(1);
    expect(ast!.riskDecls[0].type).toBe('RiskDeclaration');
  });

  it('extracts risk config', () => {
    const source = `candles({ symbol: "BTCUSD" });
      risk({ max_position_pct: 20, daily_loss_limit: 3, max_trades_per_day: 10 });`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config?.maxPositionPct).toBe(20);
    expect(config?.dailyLossLimit).toBe(3);
    expect(config?.maxTradesPerDay).toBe(10);
  });

  it('extracts all risk fields', () => {
    const source = `candles({ symbol: "BTCUSD" });
      risk({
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
      });`;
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
    const source = `candles({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config).toBeUndefined();
  });

  it('returns undefined when risk() has no valid args', () => {
    const source = `candles({ symbol: "BTCUSD" }); risk();`;
    const { ast } = parse(source);
    const config = extractRiskConfig(ast!.riskDecls);
    expect(config).toBeUndefined();
  });
});

describe('mode() declaration', () => {
  it('parses mode() declaration', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ mode_type: "live" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.modeDecl).not.toBeNull();
    expect(ast!.modeDecl!.type).toBe('ModeDeclaration');
  });

  it('extracts mode from the legacy mode_type alias', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ mode_type: "backtest" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
  });

  it('extracts mode with script name', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ mode_type: "backtest", script_name: "My Strategy" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
  });

  it('handles mode() with only mode name', () => {
    const source = `candles({ symbol: "BTCUSD" });
      mode({ mode_type: "paper" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('paper');
  });
});

describe('merge precedence', () => {
  it('declarations provide broker and mode config', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "1m" });
      broker({ adapter: "demotrader.net", email: "decl@example.com" });
      mode({ mode_type: "live" });`;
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
    const source = `candles({ symbol: "ETHUSD", resolution: "5m" });
      mode({ mode_type: "live" });`;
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
    const source = `candles({ symbol: "BTCUSD", resolution: "1m" });
      mode({ type: "live" });`;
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
    const source = `candles({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);

    const dataDeclConfig = extractDataConfig(ast!.candlesDecls);

    const merged = mergeDataConfigs({}, dataDeclConfig, undefined);

    expect(merged.symbol).toBe('BTCUSD');
  });
});

// ── Object-Parameter Syntax ─────────────────────────────────────────────────────
// A single object literal is the only accepted argument shape for a top-level
// declaration. The Python/Pine named-arg spelling is rejected at parse time.

describe('object-parameter syntax', () => {
  it('candles() accepts object syntax', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "5m", bars: 300, adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('5m');
    expect(config.bars).toBe(300);
    expect(config.provider).toBe('demotrader.net');
  });

  it('named-arg candles() produces a parse error', () => {
    const source = `candles(symbol: "BTCUSD", resolution: "5m");`;
    const { errors } = parse(source);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatch(/named-arg syntax/);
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

  it('broker() rejects the named-arg spelling of the same fields', () => {
    const namedArg = `candles({ symbol: "BTCUSD" });
      broker(adapter: "demotrader.net", email: "user@example.com", config: { allocated_capital: 10000 });`;
    const { errors } = parse(namedArg);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("broker() does not accept named-arg syntax (got 'adapter:')");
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

  it('risk() rejects the named-arg spelling of the same fields', () => {
    const namedArg = `candles({ symbol: "BTCUSD" });
      risk(max_order_qty: 100, daily_loss_limit: 5, kill_switch: true);`;
    const { errors } = parse(namedArg);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("risk() does not accept named-arg syntax (got 'max_order_qty:')");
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
    const namedArg = `candles({ symbol: "BTCUSD" });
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

  it('mode() accepts "mode" as alias for type', () => {
    const source = `mode({ mode: "backtest", script_name: "the script name" });
      candles({ symbol: "BTCUSD" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('backtest');
    const name = extractScriptName(ast!.modeDecl!);
    expect(name).toBe('the script name');
  });

  it('candles() uses "resolution" as canonical field name', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "5m", bars: 300 });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const config = extractDataConfig(ast!.candlesDecls);
    expect(config.symbol).toBe('BTCUSD');
    expect(config.timeframe).toBe('5m');
    expect(config.bars).toBe(300);
  });

  it('"resolution_type" is no longer accepted in candles()', () => {
    const source = `candles({ symbol: "BTCUSD", resolution_type: "5m", bars: 300 });`;
    const { ast } = parse(source);
    const config = extractDataConfig(ast!.candlesDecls);
    // resolution_type is not aliased — it passes through as an unknown field
    expect(config.timeframe).toBeUndefined();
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
    const legacy = `candles({ symbol: "BTCUSD" });
      broker({ adapter: "test", position_type: "hedging" });`;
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

  it('mode() canonical field is "type"', () => {
    const source = `mode({ type: "live" });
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

  it('mode() legacy "mode" still works via alias', () => {
    const source = `mode({ mode: "indicator" });
      candles({ symbol: "BTCUSD" });`;
    const { ast } = parse(source);
    const config = extractModeConfig(ast!.modeDecl!);
    expect(config.mode).toBe('indicator');
  });
});

// ── Named-Arg Rejection ─────────────────────────────────────────────────────────
// The `identifier: value` spelling was never JavaScript and is rejected by every
// top-level declaration. An object literal is the only accepted argument shape.

describe('named-arg declarations are rejected', () => {
  const cases: Array<[string, string, string]> = [
    ['mode', 'mode_type', `mode(mode_type: "backtest");`],
    ['candles', 'symbol', `candles(symbol: "BTCUSD");`],
    ['ticks', 'symbol', `ticks(symbol: "EURUSD", adapter: "demotrader.net");`],
    ['broker', 'adapter', `broker(adapter: "sim");`],
    ['risk', 'max_order_qty', `risk(max_order_qty: 100);`],
  ];

  for (const [decl, firstField, source] of cases) {
    it(`${decl}() rejects it with the object-literal shape in the message`, () => {
      const { errors } = parse(source);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`${decl}() does not accept named-arg syntax (got '${firstField}:')`);
      expect(errors[0]).toContain(`${decl}({`);
    });
  }

  it('one declaration is one error, however many fields it names', () => {
    const source = `broker(adapter: "sim", email: "a@b.c", password: "p", token: "t", login: "1");`;
    const { errors } = parse(source);
    expect(errors).toHaveLength(1);
  });

  it('every offending declaration is reported', () => {
    const source = `mode(type: "backtest");
      broker(adapter: "sim");
      risk(max_order_qty: 100);`;
    const { errors } = parse(source);
    expect(errors).toHaveLength(3);
  });

  it('object-literal declarations produce no errors', () => {
    const source = `mode({ type: "backtest" });
      candles({ symbol: "BTCUSD" });
      broker({ adapter: "sim" });
      risk({ max_order_qty: 100 });`;
    const { errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('positional mode() produces a parse error', () => {
    const source = `mode("backtest");
      candles({ symbol: "BTCUSD" });`;
    const { errors } = parse(source);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatch(/positional arguments/);
  });

  it('parse() return includes an empty warnings field', () => {
    const source = `candles({ symbol: "BTCUSD" });
      broker(adapter: "sim");`;
    const result = parse(source);
    expect(result).toHaveProperty('warnings');
    expect(result.warnings).toEqual([]);
  });
});
