import { describe, it, expect } from 'vitest';
import { qsOrderRequestToBrokerRequest, brokerTradeToQSFill, mapBrokerStatusToQS } from '../src/trading/canonical-mappers.ts';
import type { QSOrderRequest } from '../src/trading/canonical-types.ts';
import type { BrokerTrade } from '../src/broker/types.ts';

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
