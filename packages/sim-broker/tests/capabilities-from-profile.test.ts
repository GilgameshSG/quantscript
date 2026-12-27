// Capabilities derived from the execution profile (docs/crypto-execution-design.md §5.1).
// The full-object pins below are the OSS-side parity anchor: a live gateway serving
// the same venue must report identical capability flags.

import { describe, it, expect } from 'vitest';
import { SimBroker } from '../src/sim-broker.ts';
import { SimEngine } from '../src/sim-engine.ts';
import { DEFAULT_STRATEGY_CONFIG, type StrategyConfig } from '../src/types.ts';
import {
  BarMatchHedging,
  CryptoSpotStrategy,
  CryptoFuturesStrategy,
  USEquitiesStrategy,
  CRYPTO_SPOT_CAPABILITIES,
  CRYPTO_FUTURES_CAPABILITIES,
  US_EQUITIES_CAPABILITIES,
} from '../src/strategies/presets.ts';
import { NoFee } from '../src/strategies/fee-strategies.ts';
import type { BrokerCapabilities } from '../src/canonical/canonical-types.ts';

function makeBroker(config: Partial<StrategyConfig> = {}): SimBroker {
  return new SimBroker({ symbol: 'BTCUSDT', initialCapital: 10_000, config });
}

/** Sim defaults shared by every profile (derived flags overridden by the caller). */
const BASE_CAPS: BrokerCapabilities = {
  marketOrders: true,
  limitOrders: true,
  stopOrders: true,
  stopLimitOrders: true,
  bracketOrders: true,
  attachedStopLoss: true,
  attachedTakeProfit: true,
  reduceOnly: false,
  postOnly: false,
  clientOrderIds: true,
  orderModification: true,
  partialFills: false,
  fractionalQty: true,
  shorting: true,
  leverage: true,
  isolatedMargin: false,
  crossMargin: false,
  hedging: true,
  netting: false,
  historicalFills: true,
  liveAccountStream: false,
  pollingOnly: true,
  paperMode: true,
};

describe('capabilities from profile — full pins', () => {
  it('crypto-spot: spot holdings only, no leverage, netting, Binance spot brackets', () => {
    const caps = makeBroker({ executionStrategy: 'crypto-spot' }).capabilities();
    expect(caps).toEqual({
      ...BASE_CAPS,
      shorting: false,
      leverage: false,
      hedging: false,
      netting: true,
    });
  });

  it('crypto-futures: isolated margin, shorting, mark-price profile', () => {
    const caps = makeBroker({ executionStrategy: 'crypto-futures' }).capabilities();
    expect(caps).toEqual({
      ...BASE_CAPS,
      isolatedMargin: true,
    });
  });

  it('us-equities: whole-share quantities only, Reg T leverage', () => {
    const caps = makeBroker({ executionStrategy: 'us-equities' }).capabilities();
    expect(caps).toEqual({
      ...BASE_CAPS,
      fractionalQty: false,
      hedging: false,
      netting: true,
    });
  });

  it('forex presets report the unchanged sim defaults', () => {
    for (const name of ['bar-match-netting', 'bar-match-hedging', 'bar-wake-hedging']) {
      const caps = makeBroker({ executionStrategy: name }).capabilities();
      const expected = name === 'bar-match-netting' ? { ...BASE_CAPS, hedging: false, netting: true } : BASE_CAPS;
      expect(caps, name).toEqual(expected);
    }
  });

  it('a custom strategy without a descriptor reports the sim defaults', () => {
    const broker = new SimBroker({
      symbol: 'BTCEUR',
      position: CryptoSpotStrategy.position,
      fill: CryptoSpotStrategy.fill,
      fee: CryptoSpotStrategy.fee,
      margin: CryptoSpotStrategy.margin,
    });
    expect(broker.capabilities()).toEqual({ ...BASE_CAPS, leverage: false, hedging: false, netting: true });
    expect(BarMatchHedging.capabilities).toBeUndefined();
  });
});

describe('capability descriptor inheritance', () => {
  it('fee_model override changes mechanics, not the venue descriptor', () => {
    const broker = makeBroker({ executionStrategy: 'crypto-spot', executionOverrides: { fee_model: 'none' } });
    expect(broker.capabilities().shorting).toBe(false);
    expect(CRYPTO_SPOT_CAPABILITIES.shorting).toBe(false);
  });

  it('margin_model override flips only the axis-derived leverage flag', () => {
    const caps = makeBroker({
      executionStrategy: 'crypto-spot',
      executionOverrides: { margin_model: 'simple' },
    }).capabilities();
    expect(caps.leverage).toBe(true);   // derived from the effective margin axis
    expect(caps.shorting).toBe(false);  // descriptor is a venue fact
  });

  it('a strategy overlay without capabilities keeps the base preset descriptor (#149)', () => {
    const overlay = {
      name: 'crypto-spot',
      position: CryptoSpotStrategy.position,
      fill: CryptoSpotStrategy.fill,
      fee: new NoFee(),
      margin: CryptoSpotStrategy.margin,
    };
    const engine = new SimEngine(
      { ...DEFAULT_STRATEGY_CONFIG, executionStrategy: 'crypto-spot' },
      undefined,
      overlay,
    );
    expect(engine.strategy.fee.model).toBe('none');
    expect(engine.strategy.capabilities).toEqual(CRYPTO_SPOT_CAPABILITIES);
  });

  it('reconfigure() follows the config preset in both directions', () => {
    const engine = new SimEngine({ ...DEFAULT_STRATEGY_CONFIG, executionStrategy: 'crypto-spot' });
    expect(engine.strategy.capabilities).toEqual(CRYPTO_SPOT_CAPABILITIES);

    engine.reconfigure({ executionStrategy: 'bar-match-hedging' });
    expect(engine.strategy.capabilities).toBeUndefined();

    engine.reconfigure({ executionStrategy: 'us-equities' });
    expect(engine.strategy.capabilities).toEqual(US_EQUITIES_CAPABILITIES);
  });

  it('presets carry frozen descriptors and maker-taker fee defaults for crypto profiles', () => {
    expect(CryptoSpotStrategy.capabilities).toBe(CRYPTO_SPOT_CAPABILITIES);
    expect(CryptoFuturesStrategy.capabilities).toBe(CRYPTO_FUTURES_CAPABILITIES);
    expect(USEquitiesStrategy.capabilities).toBe(US_EQUITIES_CAPABILITIES);
    expect(Object.isFrozen(CRYPTO_SPOT_CAPABILITIES)).toBe(true);
    expect(CryptoSpotStrategy.fee.model).toBe('maker-taker');
    expect(CryptoFuturesStrategy.fee.model).toBe('maker-taker');
    expect(USEquitiesStrategy.fee.model).toBe('none');
  });
});
