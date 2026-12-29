// ── Broker Config Schema ────────────────────────────────────────────────────────
// Single declarative descriptor for every broker()/SimEngine setting. Drives
// the Labs Sim Broker form, validation, mapping, whitelists and report echo.
// Keys are the snake_case broker() config vocabulary; executable targets are
// mapped by the form layer.

import type { BuiltinStrategyName } from './strategies/types.ts';
import { BUILTIN_STRATEGIES } from './strategies/presets.ts';
import { DEFAULT_STRATEGY_CONFIG, buildSwapWeekdayMultipliers } from './types.ts';

export type BrokerConfigGroupId = 'capital' | 'execution' | 'fees-margin' | 'swaps';

export interface BrokerConfigGroup {
  id: BrokerConfigGroupId;
  label: string;
  advanced?: boolean;
}

export const BROKER_CONFIG_GROUPS: readonly BrokerConfigGroup[] = [
  { id: 'capital', label: 'Capital & Costs' },
  { id: 'execution', label: 'Execution Strategy' },
  { id: 'fees-margin', label: 'Fees & Margin' },
  { id: 'swaps', label: 'Swaps', advanced: true },
];

export interface BrokerFieldOption {
  value: string | number;
  label: string;
}

export type BrokerFieldKind = 'number' | 'int' | 'enum' | 'string' | 'weekday-array';

export interface BrokerFieldDescriptor {
  /** snake_case broker() config key (or form-only axis key like position_model). */
  key: string;
  kind: BrokerFieldKind;
  group: BrokerConfigGroupId;
  label: string;
  help?: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number | 'any';
  options?: BrokerFieldOption[];
  default: number | string | number[];
  /** Form-only: when true the value may be the 'preset' sentinel meaning "inherit
   *  from the selected execution_strategy preset". */
  presetSentinel?: boolean;
  /** Only meaningful in live mode; excluded from the simulation form. */
  liveOnly?: boolean;
  /** Needs a finer data series that Labs does not load; rendered disabled. */
  requiresFineSeries?: boolean;
  /** Row is shown only when the referenced field's value is in `in`. */
  visibleWhen?: { key: string; in: (string | number)[] };
  /** Row is shown but disabled when the referenced field equals `equals`. */
  disabledWhen?: { key: string; equals: string | number };
}

export const EXECUTION_STRATEGY_NAMES: BuiltinStrategyName[] = Object.keys(BUILTIN_STRATEGIES) as BuiltinStrategyName[];
export const POSITION_MODEL_NAMES = ['hedging', 'netting', 'isolated', 'cross'] as const;
export const FILL_MODEL_NAMES = ['bar-touch', 'bar-wake', 'bar-close', 'mark-price'] as const;
export const FEE_MODEL_NAMES = ['none', 'per-lot', 'percent', 'maker-taker', 'per-share'] as const;
export const MARGIN_MODEL_NAMES = ['none', 'simple', 'reg-t', 'funding-rate', 'portfolio'] as const;

const SETTLEMENT_DAYS: BrokerFieldOption[] = [
  { value: 0, label: 'Sunday' },
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
];

const EXECUTION_LABELS: Record<string, string> = {
  'bar-match-netting': 'Bar match — netting',
  'bar-match-hedging': 'Bar match — hedging',
  'bar-wake-hedging': 'Bar wake — hedging',
  'crypto-spot': 'Crypto spot',
  'crypto-futures': 'Crypto futures',
  'us-equities': 'US equities',
};

const PRESET_OPTION: BrokerFieldOption = { value: 'preset', label: 'From preset' };

export const BROKER_CONFIG_FIELDS: readonly BrokerFieldDescriptor[] = [
  // ── Capital & Costs ──────────────────────────────────────────────────────────
  {
    key: 'initial_capital', kind: 'number', group: 'capital', label: 'Initial capital',
    min: 0, step: 'any', default: DEFAULT_STRATEGY_CONFIG.initialCapital,
    help: 'Starting balance for the simulated account.',
  },
  {
    key: 'currency', kind: 'string', group: 'capital', label: 'Currency',
    default: DEFAULT_STRATEGY_CONFIG.currency,
    help: 'Account currency code.',
  },
  {
    key: 'leverage', kind: 'int', group: 'capital', label: 'Leverage',
    min: 1, step: 1, default: DEFAULT_STRATEGY_CONFIG.leverage,
    help: 'Maximum notional exposure per unit of margin.',
  },
  {
    key: 'spread', kind: 'number', group: 'capital', label: 'Spread',
    min: 0, step: 'any', default: DEFAULT_STRATEGY_CONFIG.spread,
    unit: 'price units',
    help: 'Fixed bid/ask spread. Buys fill at ask, sells at bid (requires bar-touch or bar-wake fill).',
  },
  {
    key: 'candle_price', kind: 'enum', group: 'capital', label: 'Candle price',
    options: [{ value: 'mid', label: 'Mid' }, { value: 'bid', label: 'Bid' }],
    default: DEFAULT_STRATEGY_CONFIG.candlePrice,
    disabledWhen: { key: 'spread', equals: 0 },
    help: 'What the candle series represents: mid = straddled by bid/ask; bid = candles are bid prices (MT5 convention).',
  },
  {
    key: 'slippage', kind: 'number', group: 'capital', label: 'Slippage',
    min: 0, step: 'any', default: DEFAULT_STRATEGY_CONFIG.slippage,
    unit: 'points',
    help: 'Adverse price movement applied to market fills, in the symbol\'s points — 1 point on EURUSD is 0.00001.',
  },

  // ── Execution Strategy ───────────────────────────────────────────────────────
  {
    key: 'execution_strategy', kind: 'enum', group: 'execution', label: 'Preset',
    options: EXECUTION_STRATEGY_NAMES.map(name => ({ value: name, label: EXECUTION_LABELS[name] ?? name })),
    default: DEFAULT_STRATEGY_CONFIG.executionStrategy as string,
    help: 'Base strategy preset; the axis controls below override individual models.',
  },
  {
    key: 'position_model', kind: 'enum', group: 'execution', label: 'Position mode',
    options: [
      PRESET_OPTION,
      ...POSITION_MODEL_NAMES.map(name => ({
        value: name,
        label: name === 'isolated' ? 'Isolated margin' : name === 'cross' ? 'Cross margin' : name[0].toUpperCase() + name.slice(1),
      })),
    ],
    default: 'preset', presetSentinel: true,
    help: 'Netting allows one position per symbol; hedging allows simultaneous long and short positions.',
  },
  {
    key: 'fill_model', kind: 'enum', group: 'execution', label: 'Fill model',
    options: [
      PRESET_OPTION,
      { value: 'bar-touch', label: 'Bar touch (OHLC)' },
      { value: 'bar-wake', label: 'Bar wake (bar close)' },
      { value: 'bar-close', label: 'Bar close (next open)' },
      { value: 'mark-price', label: 'Mark price' },
    ],
    default: 'preset', presetSentinel: true,
    help: 'How orders and exits match against bars. Bar wake matches live-deployment semantics.',
  },
  {
    key: 'fill_timeframe', kind: 'string', group: 'execution', label: 'Fill timeframe',
    default: '', requiresFineSeries: true,
    help: 'Finer timeframe for intrabar fills (e.g. 1m). Labs has no fine feed; CLI-only.',
  },

  // ── Fees & Margin ────────────────────────────────────────────────────────────
  {
    key: 'fee_model', kind: 'enum', group: 'fees-margin', label: 'Fee model',
    options: [
      PRESET_OPTION,
      { value: 'none', label: 'None' },
      { value: 'per-lot', label: 'Per lot' },
      { value: 'percent', label: 'Percent' },
      { value: 'maker-taker', label: 'Maker-taker' },
      { value: 'per-share', label: 'Per share' },
    ],
    default: 'preset', presetSentinel: true,
    help: 'Commission model charged on both entry and exit fills.',
  },
  {
    key: 'fee_percent', kind: 'number', group: 'fees-margin', label: 'Fee percent',
    min: 0, step: 'any', default: 0, unit: '% of notional',
    visibleWhen: { key: 'fee_model', in: ['percent'] },
    help: 'Percentage of fill notional charged per side.',
  },
  {
    key: 'per_lot_fee', kind: 'number', group: 'fees-margin', label: 'Per-lot fee',
    min: 0, step: 'any', default: 10, unit: 'per lot',
    visibleWhen: { key: 'fee_model', in: ['per-lot'] },
    help: 'Fixed fee per lot per side.',
  },
  {
    key: 'maker_fee', kind: 'number', group: 'fees-margin', label: 'Maker fee',
    min: 0, step: 'any', default: 0.001, unit: 'rate',
    visibleWhen: { key: 'fee_model', in: ['maker-taker'] },
    help: 'Fee rate for maker fills.',
  },
  {
    key: 'taker_fee', kind: 'number', group: 'fees-margin', label: 'Taker fee',
    min: 0, step: 'any', default: 0.001, unit: 'rate',
    visibleWhen: { key: 'fee_model', in: ['maker-taker'] },
    help: 'Fee rate for taker fills.',
  },
  {
    key: 'margin_model', kind: 'enum', group: 'fees-margin', label: 'Margin model',
    options: [
      PRESET_OPTION,
      { value: 'none', label: 'None (cash)' },
      { value: 'simple', label: 'Simple' },
      { value: 'reg-t', label: 'Reg-T' },
      { value: 'funding-rate', label: 'Funding rate' },
      { value: 'portfolio', label: 'Portfolio' },
    ],
    default: 'preset', presetSentinel: true,
    help: 'Margin requirement and liquidation model.',
  },
  {
    key: 'stop_out_level', kind: 'number', group: 'fees-margin', label: 'Stop-out level',
    min: 0, max: 100, step: 'any', default: 50, unit: '%',
    visibleWhen: { key: 'margin_model', in: ['preset', 'simple', 'funding-rate', 'portfolio'] },
    help: 'Margin level at which positions are liquidated.',
  },

  // ── Swaps (advanced) ─────────────────────────────────────────────────────────
  {
    key: 'swap_mode', kind: 'enum', group: 'swaps', label: 'Swap mode',
    options: [
      { value: 'disabled', label: 'Disabled' },
      { value: 'points', label: 'Points' },
      { value: 'money', label: 'Money' },
      { value: 'interest', label: 'Interest (%/year)' },
    ],
    default: DEFAULT_STRATEGY_CONFIG.swapMode,
    help: 'How overnight swap charges are expressed.',
  },
  {
    key: 'swap_long', kind: 'number', group: 'swaps', label: 'Swap long',
    step: 'any', default: DEFAULT_STRATEGY_CONFIG.swapLong, unit: 'per day',
    disabledWhen: { key: 'swap_mode', equals: 'disabled' },
    help: 'Long-side overnight swap rate in the unit selected by swap mode.',
  },
  {
    key: 'swap_short', kind: 'number', group: 'swaps', label: 'Swap short',
    step: 'any', default: DEFAULT_STRATEGY_CONFIG.swapShort, unit: 'per day',
    disabledWhen: { key: 'swap_mode', equals: 'disabled' },
    help: 'Short-side overnight swap rate in the unit selected by swap mode.',
  },
  {
    key: 'swap_3day', kind: 'enum', group: 'swaps', label: 'Triple-swap day',
    options: SETTLEMENT_DAYS, default: DEFAULT_STRATEGY_CONFIG.swap3Day,
    disabledWhen: { key: 'swap_mode', equals: 'disabled' },
    help: 'Weekday that charges triple swap (MT5 Swap3Day convention).',
  },
  {
    key: 'swap_year_days', kind: 'enum', group: 'swaps', label: 'Year-days basis',
    options: [{ value: 360, label: '360' }, { value: 365, label: '365' }],
    default: DEFAULT_STRATEGY_CONFIG.swapYearDays,
    disabledWhen: { key: 'swap_mode', equals: 'disabled' },
    help: 'Day-count basis for interest-mode swaps.',
  },
  {
    key: 'swap_rates', kind: 'weekday-array', group: 'swaps', label: 'Weekday multipliers',
    default: buildSwapWeekdayMultipliers(DEFAULT_STRATEGY_CONFIG.swap3Day),
    disabledWhen: { key: 'swap_mode', equals: 'disabled' },
    help: 'Per-weekday swap multipliers (Sun..Sat). Defaults to 3x on the triple-swap day.',
  },

  // Live-only setting: read by brokerConfigFromFields on the live path.
  {
    key: 'allocated_capital', kind: 'number', group: 'capital', label: 'Allocated capital',
    min: 0, step: 'any', default: 0, liveOnly: true,
    help: 'Live deployments only: capital allocated to this strategy from a shared account.',
  },
];

/** Distinct schema keys for the simulation form (excludes live-only settings). */
export const FORM_FIELD_KEYS: readonly string[] = BROKER_CONFIG_FIELDS.filter(f => !f.liveOnly).map(f => f.key);

const FIELD_BY_KEY = new Map(BROKER_CONFIG_FIELDS.map(f => [f.key, f]));

export function getBrokerConfigField(key: string): BrokerFieldDescriptor | undefined {
  return FIELD_BY_KEY.get(key);
}

/** Validate a single schema-keyed value. Returns an error message or null. */
export function validateBrokerConfigValue(key: string, value: unknown): string | null {
  const field = FIELD_BY_KEY.get(key);
  if (!field) return null;
  switch (field.kind) {
    case 'number':
    case 'int': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter a number';
      if (field.kind === 'int' && !Number.isInteger(value)) return 'Enter a whole number';
      if (field.min !== undefined && value < field.min) return `Must be at least ${field.min}`;
      if (field.max !== undefined && value > field.max) return `Must be at most ${field.max}`;
      return null;
    }
    case 'enum': {
      const options = field.options ?? [];
      return options.some(o => o.value === value) ? null : 'Choose a valid option';
    }
    case 'string': {
      if (typeof value !== 'string') return 'Enter text';
      if (key === 'currency' && value.trim() === '') return 'Enter a currency code';
      return null;
    }
    case 'weekday-array': {
      if (!Array.isArray(value) || value.length !== 7) return 'Enter 7 weekday multipliers';
      if (!value.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
        return 'Multipliers must be 0 or more';
      }
      return null;
    }
  }
}
