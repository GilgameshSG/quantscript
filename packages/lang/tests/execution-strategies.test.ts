import { describe, it, expect } from 'vitest';
import {
  // Position strategies
  NettingPosition,
  HedgingPosition,
  IsolatedMarginPosition,
  CrossMarginPosition,
  // Fill strategies
  BarTouchFill,
  BarCloseFill,
  MarkPriceFill,
  // Fee strategies
  NoFee,
  PerLotFee,
  MakerTakerFee,
  PerShareFee,
  // Margin strategies
  NoMargin,
  SimpleMargin,
  RegTMargin,
  FundingRateMargin,
  // Presets
  BarMatchNetting,
  BarMatchHedging,
  CryptoSpotStrategy,
  CryptoFuturesStrategy,
  USEquitiesStrategy,
  getBuiltinStrategy,
  BUILTIN_STRATEGIES,
} from '@quantscript/sim-broker';
import type { Trade, Order, StrategyConfig } from '../src/trading/types.ts';
import type { Candle } from '../src/types.ts';
import { DEFAULT_STRATEGY_CONFIG } from '../src/trading/types.ts';

// ── Test Helpers ──────────────────────────────────────────────────────────────────

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    ticket: 1,
    entryId: 'test',
    direction: 'buy',
    entryPrice: 100,
    qty: 1,
    entryBar: 0,
    pnl: 0,
    grossPnl: 0,
    commission: 0,
    status: 'open',
    seqId: 1,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'test',
    direction: 'buy',
    qty: 1,
    qtyType: 'fixed',
    orderType: 'market',
    barIndex: 0,
    status: 'pending',
    seqId: 1,
    ...overrides,
  };
}

function makeCandle(overrides: Partial<Candle> = {}): Candle {
  return {
    time: 0,
    open: 100,
    high: 110,
    low: 90,
    close: 105,
    volume: null,
    ...overrides,
  };
}

// ── Position Strategies ───────────────────────────────────────────────────────────

describe('Position Strategies', () => {
  describe('NettingPosition', () => {
    const strategy = new NettingPosition();

    it('has netting model', () => {
      expect(strategy.model).toBe('netting');
    });

    it('resolves opposing order as close', () => {
      const trades = [makeTrade({ direction: 'buy' })];
      const order = makeOrder({ direction: 'sell' });
      expect(strategy.resolveOpposingOrder(trades, order)).toBe('close');
    });

    it('resolves same-direction order as add (MT5 netting VWAP merge)', () => {
      const trades = [makeTrade({ direction: 'buy' })];
      const order = makeOrder({ direction: 'buy' });
      expect(strategy.resolveOpposingOrder(trades, order)).toBe('add');
    });

    it('opens a new position when the symbol book is empty', () => {
      const order = makeOrder({ direction: 'buy' });
      expect(strategy.resolveOpposingOrder([], order)).toBe('hedge');
    });

    it('selects trades to close using FIFO', () => {
      const trades = [
        makeTrade({ seqId: 1, qty: 1 }),
        makeTrade({ seqId: 2, qty: 1 }),
      ];
      const selected = strategy.selectTradesToClose(trades, 1, 'FIFO');
      expect(selected).toHaveLength(1);
      expect(selected[0].seqId).toBe(1);
    });
  });

  describe('HedgingPosition', () => {
    const strategy = new HedgingPosition();

    it('has hedging model', () => {
      expect(strategy.model).toBe('hedging');
    });

    it('resolves opposing order as hedge', () => {
      const trades = [makeTrade({ direction: 'buy' })];
      const order = makeOrder({ direction: 'sell' });
      expect(strategy.resolveOpposingOrder(trades, order)).toBe('hedge');
    });
  });

  describe('IsolatedMarginPosition', () => {
    const strategy = new IsolatedMarginPosition();

    it('has isolated model', () => {
      expect(strategy.model).toBe('isolated');
    });
  });

  describe('CrossMarginPosition', () => {
    const strategy = new CrossMarginPosition();

    it('has cross model', () => {
      expect(strategy.model).toBe('cross');
    });
  });
});

// ── Fill Strategies ───────────────────────────────────────────────────────────────

describe('Fill Strategies', () => {
  describe('BarTouchFill', () => {
    const strategy = new BarTouchFill();

    it('has bar-touch model', () => {
      expect(strategy.model).toBe('bar-touch');
    });

    it('fills market order at bar open', () => {
      const bar = makeCandle({ open: 100, high: 110, low: 90, close: 105 });
      const order = makeOrder({ orderType: 'market', direction: 'buy' });
      const results = strategy.processBar(bar, [order], DEFAULT_STRATEGY_CONFIG);
      expect(results).toHaveLength(1);
      expect(results[0].fillPrice).toBe(100);
    });

    it('fills limit order when price touches', () => {
      const bar = makeCandle({ open: 100, high: 110, low: 90, close: 105 });
      const order = makeOrder({ orderType: 'limit', limitPrice: 95, direction: 'buy' });
      const results = strategy.processBar(bar, [order], DEFAULT_STRATEGY_CONFIG);
      expect(results).toHaveLength(1);
      expect(results[0].fillPrice).toBe(95);
    });

    it('does not fill limit order when price does not touch', () => {
      const bar = makeCandle({ open: 100, high: 110, low: 95, close: 105 });
      const order = makeOrder({ orderType: 'limit', limitPrice: 90, direction: 'buy' });
      const results = strategy.processBar(bar, [order], DEFAULT_STRATEGY_CONFIG);
      expect(results).toHaveLength(0);
    });
  });

  describe('BarCloseFill', () => {
    const strategy = new BarCloseFill();

    it('has bar-close model', () => {
      expect(strategy.model).toBe('bar-close');
    });
  });

  describe('MarkPriceFill', () => {
    const strategy = new MarkPriceFill();

    it('has mark-price model', () => {
      expect(strategy.model).toBe('mark-price');
    });

    it('fills at bar close (mark price approximation)', () => {
      const bar = makeCandle({ open: 100, high: 110, low: 90, close: 105 });
      const order = makeOrder({ orderType: 'market', direction: 'buy' });
      const results = strategy.processBar(bar, [order], DEFAULT_STRATEGY_CONFIG);
      expect(results).toHaveLength(1);
      expect(results[0].fillPrice).toBe(105);
    });
  });
});

// ── Fee Strategies ────────────────────────────────────────────────────────────────

describe('Fee Strategies', () => {
  describe('NoFee', () => {
    const strategy = new NoFee();

    it('has none model', () => {
      expect(strategy.model).toBe('none');
    });

    it('calculates zero fee', () => {
      const fee = strategy.calculateFee(undefined, 100, 1, true, DEFAULT_STRATEGY_CONFIG);
      expect(fee).toBe(0);
    });
  });

  describe('PerLotFee', () => {
    const strategy = new PerLotFee({ perLot: 10 });

    it('has per-lot model', () => {
      expect(strategy.model).toBe('per-lot');
    });

    it('calculates fee per lot', () => {
      const fee = strategy.calculateFee(undefined, 100, 2, true, DEFAULT_STRATEGY_CONFIG);
      expect(fee).toBe(20); // 2 lots * 10 per lot
    });
  });

  describe('MakerTakerFee', () => {
    const strategy = new MakerTakerFee({ maker: 0.001, taker: 0.002 });

    it('has maker-taker model', () => {
      expect(strategy.model).toBe('maker-taker');
    });

    it('calculates maker fee', () => {
      const fee = strategy.calculateFee(undefined, 100, 1, true, DEFAULT_STRATEGY_CONFIG);
      expect(fee).toBe(0.1); // 100 * 1 * 0.001
    });

    it('calculates taker fee', () => {
      const fee = strategy.calculateFee(undefined, 100, 1, false, DEFAULT_STRATEGY_CONFIG);
      expect(fee).toBe(0.2); // 100 * 1 * 0.002
    });
  });

  describe('PerShareFee', () => {
    const strategy = new PerShareFee({ perShare: 0.005, minFee: 1, secFeeRate: 0 });

    it('has per-share model', () => {
      expect(strategy.model).toBe('per-share');
    });

    it('calculates fee per share with minimum', () => {
      const fee = strategy.calculateFee(undefined, 100, 10, true, DEFAULT_STRATEGY_CONFIG);
      expect(fee).toBe(1); // 10 * 0.005 = 0.05, but min is 1
    });

    it('calculates fee per share above minimum', () => {
      const fee = strategy.calculateFee(undefined, 100, 1000, true, DEFAULT_STRATEGY_CONFIG);
      expect(fee).toBe(5); // 1000 * 0.005 = 5
    });
  });
});

// ── Margin Strategies ─────────────────────────────────────────────────────────────

describe('Margin Strategies', () => {
  describe('NoMargin', () => {
    const strategy = new NoMargin();

    it('has none model', () => {
      expect(strategy.model).toBe('none');
    });

    it('calculates zero margin', () => {
      const trade = makeTrade();
      const margin = strategy.calculateMargin(trade, 100, 1);
      expect(margin).toBe(0);
    });

    it('does not trigger liquidation', () => {
      const trade = makeTrade();
      const event = strategy.checkLiquidation(1000, [trade], makeCandle(), 1, 0);
      expect(event).toBeNull();
    });
  });

  describe('SimpleMargin', () => {
    const strategy = new SimpleMargin();

    it('has simple model', () => {
      expect(strategy.model).toBe('simple');
    });

    it('calculates margin as notional / leverage', () => {
      const trade = makeTrade({ entryPrice: 100, qty: 1 });
      const margin = strategy.calculateMargin(trade, 100, 10);
      expect(margin).toBe(10); // 100 * 1 / 10
    });

    it('triggers liquidation when equity is below margin', () => {
      const trade = makeTrade({ entryPrice: 100, qty: 10, direction: 'buy' });
      const bar = makeCandle({ close: 10 }); // Price dropped 90%
      // usedMargin = 10 * 10 / 10 = 10, stopOutLevel = 10 * 0.5 = 5
      // equity = 5, which is < 5? No, need equity < 5
      const event = strategy.checkLiquidation(4, [trade], bar, 10, 0);
      expect(event).not.toBeNull();
      expect(event?.reason).toBe('stop-out');
    });
  });

  describe('RegTMargin', () => {
    const strategy = new RegTMargin();

    it('has reg-t model', () => {
      expect(strategy.model).toBe('reg-t');
    });

    it('calculates margin as 50% of notional', () => {
      const trade = makeTrade({ entryPrice: 100, qty: 1 });
      const margin = strategy.calculateMargin(trade, 100, 2);
      expect(margin).toBe(50); // 100 * 1 * 0.5
    });
  });

  describe('FundingRateMargin', () => {
    const strategy = new FundingRateMargin();

    it('has funding-rate model', () => {
      expect(strategy.model).toBe('funding-rate');
    });

    it('applies funding rate', () => {
      const trades = [makeTrade({ direction: 'buy', qty: 1 })];
      const payment = strategy.applyFundingRate?.(trades, 0.0001, Date.now());
      expect(payment).toBeDefined();
    });
  });
});

// ── Pre-composed Strategies ───────────────────────────────────────────────────────

describe('Pre-composed Strategies', () => {
  describe('BarMatchNetting', () => {
    it('has correct name', () => {
      expect(BarMatchNetting.name).toBe('bar-match-netting');
    });

    it('uses netting position', () => {
      expect(BarMatchNetting.position.model).toBe('netting');
    });

    it('uses bar-touch fill', () => {
      expect(BarMatchNetting.fill.model).toBe('bar-touch');
    });

    it('uses no fee', () => {
      expect(BarMatchNetting.fee.model).toBe('none');
    });

    it('uses simple margin', () => {
      expect(BarMatchNetting.margin.model).toBe('simple');
    });
  });

  describe('BarMatchHedging', () => {
    it('has correct name', () => {
      expect(BarMatchHedging.name).toBe('bar-match-hedging');
    });

    it('uses hedging position', () => {
      expect(BarMatchHedging.position.model).toBe('hedging');
    });

    it('charges no fee by default (fees are opt-in via fee_model)', () => {
      expect(BarMatchHedging.fee.model).toBe('none');
    });
  });

  describe('CryptoSpotStrategy', () => {
    it('has correct name', () => {
      expect(CryptoSpotStrategy.name).toBe('crypto-spot');
    });

    it('uses netting position', () => {
      expect(CryptoSpotStrategy.position.model).toBe('netting');
    });

    it('defaults to maker-taker fees (0.1% / 0.1%)', () => {
      expect(CryptoSpotStrategy.fee.model).toBe('maker-taker');
      expect(CryptoSpotStrategy.fee.calculateFee('BTCUSDT', 50_000, 1, true, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(50, 8);
      expect(CryptoSpotStrategy.fee.calculateFee('BTCUSDT', 50_000, 1, false, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(50, 8);
    });

    it('uses no margin', () => {
      expect(CryptoSpotStrategy.margin.model).toBe('none');
    });

    it('reports spot capabilities (no shorting)', () => {
      expect(CryptoSpotStrategy.capabilities?.shorting).toBe(false);
      expect(CryptoSpotStrategy.capabilities?.bracketOrders).toBe(true);
    });
  });

  describe('CryptoFuturesStrategy', () => {
    it('has correct name', () => {
      expect(CryptoFuturesStrategy.name).toBe('crypto-futures');
    });

    it('uses isolated margin position', () => {
      expect(CryptoFuturesStrategy.position.model).toBe('isolated');
    });

    it('uses mark-price fill', () => {
      expect(CryptoFuturesStrategy.fill.model).toBe('mark-price');
    });

    it('uses funding-rate margin', () => {
      expect(CryptoFuturesStrategy.margin.model).toBe('funding-rate');
    });

    it('defaults to maker-taker fees (0.02% / 0.05%)', () => {
      expect(CryptoFuturesStrategy.fee.model).toBe('maker-taker');
      expect(CryptoFuturesStrategy.fee.calculateFee('BTCUSDT', 50_000, 1, true, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(10, 8);
      expect(CryptoFuturesStrategy.fee.calculateFee('BTCUSDT', 50_000, 1, false, DEFAULT_STRATEGY_CONFIG)).toBeCloseTo(25, 8);
    });
  });

  describe('USEquitiesStrategy', () => {
    it('has correct name', () => {
      expect(USEquitiesStrategy.name).toBe('us-equities');
    });

    it('charges no fee by default (fees are opt-in via fee_model)', () => {
      expect(USEquitiesStrategy.fee.model).toBe('none');
    });

    it('uses reg-t margin', () => {
      expect(USEquitiesStrategy.margin.model).toBe('reg-t');
    });
  });
});

// ── Strategy Registry ─────────────────────────────────────────────────────────────

describe('Strategy Registry', () => {
  it('has all built-in strategies', () => {
    expect(Object.keys(BUILTIN_STRATEGIES)).toContain('bar-match-netting');
    expect(Object.keys(BUILTIN_STRATEGIES)).toContain('bar-match-hedging');
    expect(Object.keys(BUILTIN_STRATEGIES)).toContain('crypto-spot');
    expect(Object.keys(BUILTIN_STRATEGIES)).toContain('crypto-futures');
    expect(Object.keys(BUILTIN_STRATEGIES)).toContain('us-equities');
  });

  it('getBuiltinStrategy returns strategy by name', () => {
    const strategy = getBuiltinStrategy('crypto-futures');
    expect(strategy).toBe(CryptoFuturesStrategy);
  });

  it('getBuiltinStrategy returns undefined for unknown name', () => {
    const strategy = getBuiltinStrategy('unknown');
    expect(strategy).toBeUndefined();
  });
});
