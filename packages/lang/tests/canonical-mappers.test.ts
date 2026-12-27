import { describe, it, expect } from 'vitest';
import {
  qsOrderRequestToBrokerRequest,
  brokerTradeToQSFill,
  mapBrokerStatusToQS,
  brokerInstrumentToQSSymbolInfo,
  brokerInstrumentToQSSymbolInfoView,
  qsSymbolInfoViewToBrokerInstrument,
  qsSymbolInfoViewToQSSymbolInfo,
  qsSymbolInfoToQSSymbolInfoView,
} from '../src/trading/canonical-mappers.ts';
import type { QSOrderRequest, QSSymbolInfoView } from '../src/trading/canonical-types.ts';
import type { BrokerInstrumentInfo, BrokerTrade } from '../src/broker/types.ts';

describe('qsOrderRequestToBrokerRequest — SL/TP forwarding', () => {
  it('forwards stopLoss and takeProfit when present', () => {
    const req: QSOrderRequest = {
      symbol: 'USDJPY',
      side: 'buy',
      type: 'market',
      qty: 0.01,
      stopLoss: 141.450,
      takeProfit: 141.530,
    };

    const broker = qsOrderRequestToBrokerRequest(req);

    expect(broker.stopLoss).toBe(141.450);
    expect(broker.takeProfit).toBe(141.530);
    expect(broker.symbol).toBe('USDJPY');
    expect(broker.side).toBe('buy');
    expect(broker.qty).toBe(0.01);
  });

  it('omits stopLoss and takeProfit when not provided', () => {
    const req: QSOrderRequest = {
      symbol: 'EURUSD',
      side: 'sell',
      type: 'market',
      qty: 0.1,
    };

    const broker = qsOrderRequestToBrokerRequest(req);

    expect(broker.stopLoss).toBeUndefined();
    expect(broker.takeProfit).toBeUndefined();
  });

  it('forwards only stopLoss when takeProfit is absent', () => {
    const req: QSOrderRequest = {
      symbol: 'BTCUSD',
      side: 'buy',
      type: 'limit',
      qty: 0.001,
      price: 60000,
      stopLoss: 58000,
    };

    const broker = qsOrderRequestToBrokerRequest(req);

    expect(broker.stopLoss).toBe(58000);
    expect(broker.takeProfit).toBeUndefined();
    expect(broker.limitPrice).toBe(60000);
  });

  it('forwards only takeProfit when stopLoss is absent', () => {
    const req: QSOrderRequest = {
      symbol: 'ETHUSD',
      side: 'sell',
      type: 'market',
      qty: 1,
      takeProfit: 3000,
    };

    const broker = qsOrderRequestToBrokerRequest(req);

    expect(broker.stopLoss).toBeUndefined();
    expect(broker.takeProfit).toBe(3000);
  });

  it('wire round-trip: forwards every MT5-relevant field from QSOrderRequest', () => {
    const req: QSOrderRequest = {
      symbol: 'XAUUSD',
      side: 'buy',
      type: 'limit',
      qty: 100,
      price: 2400.5,
      stopPrice: 2398,
      timeInForce: 'GTD',
      comment: 'qs-entry',
      stopLoss: 2380,
      takeProfit: 2450,
      metadata: { deploymentId: 'dep_abc', strategyId: 'strat_1', runId: 'run_9' },
    };

    const broker = qsOrderRequestToBrokerRequest(req);

    // Fields the MT5 trade request is built from
    expect(broker.symbol).toBe('XAUUSD');
    expect(broker.side).toBe('buy');
    expect(broker.type).toBe('limit');
    expect(broker.qty).toBe(100);
    expect(broker.limitPrice).toBe(2400.5);
    expect(broker.stopPrice).toBe(2398);
    expect(broker.timeInForce).toBe('GTD');
    expect(broker.comment).toBe('qs-entry');
    expect(broker.stopLoss).toBe(2380);
    expect(broker.takeProfit).toBe(2450);
    // metadata must survive — the canonical gateway derives the MT5
    // ownership comment from metadata.deploymentId server-side.
    expect(broker.metadata?.deploymentId).toBe('dep_abc');
    expect(broker.metadata?.strategyId).toBe('strat_1');
    expect(broker.metadata?.runId).toBe('run_9');
  });

  it('defaults timeInForce to GTC when absent', () => {
    const req: QSOrderRequest = { symbol: 'EURUSD', side: 'buy', type: 'market', qty: 1 };
    expect(qsOrderRequestToBrokerRequest(req).timeInForce).toBe('GTC');
  });
});

describe('brokerTradeToQSFill — deal reconciliation fields', () => {
  const trade: BrokerTrade = {
    id: '900111',
    orderId: '800222',
    symbol: 'XAUUSD',
    side: 'sell',
    price: 2410.25,
    qty: 100,
    commission: -3.5,
    swap: -1.2,
    timestamp: 1_750_000_000,
    positionId: '700333',
    pnl: 42.5,
    entryType: 'OUT',
    comment: 'qs-entry',
    metadata: { deploymentMagic: 305419896 },
  };

  it('carries orderId/positionId matching keys', () => {
    const fill = brokerTradeToQSFill(trade);
    expect(fill.orderId).toBe('800222');
    expect(fill.brokerOrderId).toBe('800222');
    expect(fill.positionId).toBe('700333');
    expect(fill.id).toBe('900111');
    expect(fill.brokerFillId).toBe('900111');
  });

  it('carries entryType, pnl, swap, commission and time', () => {
    const fill = brokerTradeToQSFill(trade);
    expect(fill.entryType).toBe('OUT');
    expect(fill.pnl).toBe(42.5);
    expect(fill.swap).toBe(-1.2);
    expect(fill.fee).toBe(-3.5);
    expect(fill.timestamp).toBe(1_750_000_000);
  });

  it('carries broker-derived metadata (deploymentMagic) for ownership matching', () => {
    const fill = brokerTradeToQSFill(trade);
    expect(fill.metadata?.deploymentMagic).toBe(305419896);
  });

  it('tolerates minimal broker trades (no orderId/pnl/metadata)', () => {
    const fill = brokerTradeToQSFill({
      id: '1', symbol: 'EURUSD', side: 'buy', price: 1.1, qty: 1,
      commission: 0, timestamp: 123,
    });
    expect(fill.orderId).toBe('');
    expect(fill.brokerOrderId).toBeNull();
    expect(fill.positionId).toBeNull();
    expect(fill.entryType).toBeNull();
    expect(fill.pnl).toBeUndefined();
    expect(fill.metadata).toBeUndefined();
  });
});

describe('mapBrokerStatusToQS — idempotent across the canonical boundary', () => {
  // A canonical gateway emits QSOrderStatus values, and the live adapter
  // re-normalizes whatever its wire returns. Collapsing a canonical status into
  // the unknown default erased Bruno's 'rejected_by_broker' before the
  // rejection could reach the audit log.
  it('passes canonical statuses through unchanged', () => {
    for (const status of ['rejected_by_broker', 'rejected_by_risk', 'acknowledged', 'submitted', 'filled', 'desynced']) {
      expect(mapBrokerStatusToQS(status)).toBe(status);
    }
  });

  it('still maps broker-native statuses and defaults unknowns', () => {
    expect(mapBrokerStatusToQS('working')).toBe('acknowledged');
    expect(mapBrokerStatusToQS('rejected')).toBe('rejected_by_broker');
    expect(mapBrokerStatusToQS('nonsense')).toBe('failed_unknown');
  });
});

// ── Instrument identity: catalog first, venue overlay, regex last ────────────────

function instrument(overrides: Partial<BrokerInstrumentInfo> = {}): BrokerInstrumentInfo {
  return {
    symbol: 'EURUSD',
    description: 'Euro vs US Dollar',
    minTick: 0.00001,
    lotSize: 100000,
    minLot: 0.01,
    maxLot: 100,
    lotStep: 0.01,
    contractSize: 100000,
    marginRate: 0.0033,
    currency: 'USD',
    digits: 5,
    point: 0.00001,
    spread: 2,
    tradingHours: null,
    ...overrides,
  };
}

const XAU_VIEW: QSSymbolInfoView = {
  symbol: 'XAUUSD',
  description: 'Gold vs US Dollar',
  minTick: 0.01,
  lotSize: 100,
  minLot: 0.01,
  maxLot: 100,
  lotStep: 0.01,
  contractSize: 100,
  marginRate: 0.01,
  currency: 'USD',
  digits: 2,
  point: 0.01,
  spread: 30,
  bid: 2000,
  ask: 2000.3,
  last: 2000.1,
  assetClass: 'commodity',
  isCfd: true,
  sessionStatus: 'closed',
};

describe('brokerInstrumentToQSSymbolInfo — catalog-first identity', () => {
  it('takes asset class and currencies from the catalog for a known symbol', () => {
    const info = brokerInstrumentToQSSymbolInfo(instrument());
    expect(info.assetClass).toBe('forex');
    expect(info.baseCurrency).toBe('EUR');
    expect(info.quoteCurrency).toBe('USD');
  });

  it('prefers the venue asset class over the naming heuristic', () => {
    const info = brokerInstrumentToQSSymbolInfo(instrument({ symbol: 'FOO', assetClass: 'forex' }));
    expect(info.assetClass).toBe('forex');
    expect(info.baseCurrency).toBeNull();
    expect(info.quoteCurrency).toBe('USD');
  });

  it('falls back to the naming rule only after catalog and venue are silent', () => {
    expect(brokerInstrumentToQSSymbolInfo(instrument({ symbol: 'XAG' })).assetClass).toBe('commodity');
    expect(brokerInstrumentToQSSymbolInfo(instrument({ symbol: 'SPX500' })).assetClass).toBe('index');
    expect(brokerInstrumentToQSSymbolInfo(instrument({ symbol: 'NOPE' })).assetClass).toBe('unknown');
  });
});

describe('minNotional — catalog mechanics, venue overlay, view round-trip', () => {
  const btcInstrument = (overrides: Partial<BrokerInstrumentInfo> = {}) => instrument({
    symbol: 'BTCUSDT', minTick: 0.01, lotStep: 0.00001, minLot: 0.00001, maxLot: 9000,
    contractSize: 1, lotSize: 1, currency: 'USDT', digits: 2, point: 0.01,
    ...overrides,
  });

  it('populates minNotional from the catalog row for a Binance USDT pair', () => {
    expect(brokerInstrumentToQSSymbolInfo(btcInstrument()).minNotional).toBe(5);
  });

  it('reports 0 for catalog rows without an exchange minimum', () => {
    expect(brokerInstrumentToQSSymbolInfo(instrument({ symbol: 'XAUUSD' })).minNotional).toBe(0);
  });

  it('lets the venue minNotional override the catalog row', () => {
    expect(brokerInstrumentToQSSymbolInfo(btcInstrument({ minNotional: 10 })).minNotional).toBe(10);
  });

  it('carries minNotional on the view and round-trips through the converters', () => {
    const view = qsSymbolInfoToQSSymbolInfoView(brokerInstrumentToQSSymbolInfo(btcInstrument()));
    expect(view.minNotional).toBe(5);
    expect(qsSymbolInfoViewToQSSymbolInfo(view).minNotional).toBe(5);

    // A view without minNotional converts to 0 and round-trips without the field.
    expect(qsSymbolInfoViewToQSSymbolInfo(XAU_VIEW).minNotional).toBe(0);
    expect(qsSymbolInfoToQSSymbolInfoView(qsSymbolInfoViewToQSSymbolInfo(XAU_VIEW)).minNotional).toBeUndefined();
  });
});

describe('brokerInstrumentToQSSymbolInfoView — identity and sessions', () => {
  it('reports catalog identity and the venue session schedule', () => {
    const venueQuotes = {
      timeZoneOffset: '-05:00',
      sun: [] as { start: string; end: string }[],
      mon: [{ start: '02:00', end: '22:00' }],
      tue: [], wed: [], thu: [], fri: [], sat: [],
    };
    const view = brokerInstrumentToQSSymbolInfoView(instrument({
      symbol: 'XAUUSD', contractSize: 100, point: 0.01, digits: 2,
      sessions: { quotes: venueQuotes, tradable: null },
    }));
    expect(view.assetClass).toBe('commodity');
    expect(view.isCfd).toBe(true);
    expect(view.sessions?.quotes?.timeZoneOffset).toBe('-05:00');
    expect(view.sessions?.quotes?.mon).toEqual([{ start: '02:00', end: '22:00' }]);
    expect(view.sessions?.tradable).toBeNull();
  });

  it('reports no sessions when the venue publishes none (no catalog fallback)', () => {
    const view = brokerInstrumentToQSSymbolInfoView(instrument({
      symbol: 'XAUUSD', contractSize: 100, point: 0.01, digits: 2,
      sessions: { quotes: null, tradable: null },
    }));
    expect(view.sessions).toEqual({ quotes: null, tradable: null });
  });

  it('derives sessionStatus from venue trading hours and defaults to open when silent', () => {
    expect(brokerInstrumentToQSSymbolInfoView(instrument()).sessionStatus).toBe('open');
    const closed = brokerInstrumentToQSSymbolInfoView(instrument({
      tradingHours: { open: '01:00', close: '23:59', timezone: 'UTC', isOpen: false },
    }));
    expect(closed.sessionStatus).toBe('closed');
  });

  it('reports an unrecognised symbol as unknown with no sessions', () => {
    const view = brokerInstrumentToQSSymbolInfoView(instrument({ symbol: 'NOPE' }));
    expect(view.assetClass).toBe('unknown');
    expect(view.isCfd).toBe(false);
    expect(view.sessions).toEqual({ quotes: null, tradable: null });
  });
});

describe('qsSymbolInfoViewToBrokerInstrument — identity/sessions round-trip', () => {
  it('preserves assetClass, isCfd and sessions and keeps tradingHours null', () => {
    const sessions: NonNullable<QSSymbolInfoView['sessions']> = {
      quotes: {
        timeZoneOffset: '+03:00',
        sun: [{ start: '00:00', end: '23:59' }],
        mon: [], tue: [], wed: [], thu: [], fri: [], sat: [],
      },
      tradable: null,
    };
    const view: QSSymbolInfoView = {
      symbol: 'BTCUSD', description: 'Bitcoin', minTick: 0.01, lotSize: 1, minLot: 0.01,
      maxLot: 10000, lotStep: 0.01, contractSize: 1, marginRate: 0.01, currency: 'USD',
      digits: 2, point: 0.01, spread: 2500, bid: 1, ask: 2, last: 1.5,
      assetClass: 'crypto', isCfd: true, sessions,
    };
    const info = qsSymbolInfoViewToBrokerInstrument(view);
    expect(info.assetClass).toBe('crypto');
    expect(info.isCfd).toBe(true);
    expect(info.sessions).toEqual(sessions);
    expect(info.tradingHours).toBeNull();

    const back = brokerInstrumentToQSSymbolInfoView(info);
    expect(back.assetClass).toBe('crypto');
    expect(back.isCfd).toBe(true);
    expect(back.sessions).toEqual(sessions);
  });
});

describe('QSSymbolInfo ↔ QSSymbolInfoView converters', () => {
  it('view → info converts lot-space bounds to base units', () => {
    const info = qsSymbolInfoViewToQSSymbolInfo(XAU_VIEW);
    expect(info.symbol).toBe('XAUUSD');
    expect(info.assetClass).toBe('commodity');
    expect(info.tickSize).toBe(0.01);
    expect(info.stepSize).toBeCloseTo(0.01 * 100, 8);
    expect(info.minQty).toBeCloseTo(0.01 * 100, 8);
    expect(info.maxQty).toBeCloseTo(100 * 100, 8);
    expect(info.contractSize).toBe(100);
    expect(info.sessionStatus).toBe('closed');
    expect(info.fractionalQty).toBe(true);
    expect(info.quoteCurrency).toBe('USD');
    expect(info.rawBrokerPayload).toBe(XAU_VIEW);
  });

  it('info → view converts bounds back to lots and derives digits from the tick size', () => {
    const back = qsSymbolInfoToQSSymbolInfoView(qsSymbolInfoViewToQSSymbolInfo(XAU_VIEW));
    expect(back.symbol).toBe('XAUUSD');
    expect(back.minTick).toBe(0.01);
    expect(back.minLot).toBeCloseTo(0.01, 8);
    expect(back.maxLot).toBeCloseTo(100, 8);
    expect(back.lotStep).toBeCloseTo(0.01, 8);
    expect(back.contractSize).toBe(100);
    expect(back.digits).toBe(2);
    expect(back.point).toBe(0.01);
    expect(back.currency).toBe('USD');
    expect(back.assetClass).toBe('commodity');
    expect(back.sessionStatus).toBe('closed');
  });

  it('derives digits for fractional tick sizes', () => {
    const view: QSSymbolInfoView = { ...XAU_VIEW, symbol: 'EURUSD', minTick: 0.00001, point: 0.00001, digits: 5, contractSize: 100000, minLot: 0.01, maxLot: 100, lotStep: 0.01 };
    const back = qsSymbolInfoToQSSymbolInfoView(qsSymbolInfoViewToQSSymbolInfo({ ...view, assetClass: 'forex' }));
    expect(back.digits).toBe(5);
    expect(back.minLot).toBeCloseTo(0.01, 8);
    expect(back.maxLot).toBeCloseTo(100, 8);
  });
});
