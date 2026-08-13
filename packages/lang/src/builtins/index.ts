// ── QuantScript — Builtins Barrel ─────────────────────────────────────────────

import type { Environment } from '../environment.ts';
import type { QSCallable } from '../environment.ts';
import type { IStateQuery, IRiskManagement } from '../trading/trade-engine.ts';
import { getTaBuiltins } from './ta.ts';
import { getMathBuiltins } from './math.ts';
import { getDateBuiltins } from './date.ts';
import { getJsonBuiltins } from './json.ts';
import { getChartBuiltins, createChartData, type ChartData, getChartLabelBuiltins, getChartLabelConstants } from './chart.ts';
import { getStrategyConstants, syncStrategyProperties, getIndicatorModeConstants } from './strategy.ts';
import { InputRegistry, createInputBuiltins } from './input.ts';
import { getTradeBuiltins, createSelectionState } from './trade.ts';
import { withArgGuard } from './types.ts';
import { EventDispatcher, getEventBuiltins } from '../trading/event-dispatcher.ts';
import type { BrokerAPI } from '../broker/broker-api.ts';

// ── Re-exports ──────────────────────────────────────────────────────────────

export { withLazySeries } from './ta.ts';
export { createChartData, classifyPlotPanes, type ChartData, type PlotData, type HLineData, type ShapeData, type BgColorData, type FillData, type LabelData, getChartLabelBuiltins, getChartLabelConstants } from './chart.ts';
export { syncStrategyProperties, getStrategyConstants, getIndicatorModeConstants } from './strategy.ts';
export { InputRegistry, createInputBuiltins } from './input.ts';
export type { InputDefinition } from './input.ts';
export { getTradeBuiltins, createSelectionState, getTradeIndicatorStubs, getRiskBuiltins, getRiskIndicatorStubs } from './trade.ts';
export type { SelectionState, TradeContext } from './trade.ts';
export { EventDispatcher, getEventBuiltins, EVENT_NAMES } from '../trading/event-dispatcher.ts';

// Array and string instance methods (extracted from interpreter.ts)
export { resolveArrayMemberAccess } from './array-methods.ts';
export { resolveStringMemberAccess } from './string-methods.ts';

// ── Register All Builtins ───────────────────────────────────────────────────

/**
 * Register all built-in namespaces into the given environment.
 * @param env      The environment to register builtins into.
 * @param chartData The ChartData instance to use for chart.* builtins (owned by FrameModel).
 * @param engine   Optional engine (IStateQuery & IRiskManagement) for strategy.* property defaults.
 * @param inputRegistry Optional InputRegistry for input.* builtins.
 */
export function registerBuiltins(env: Environment, chartData: ChartData, engine?: IStateQuery & IRiskManagement, inputRegistry?: InputRegistry): void {

  // Register namespace builtins
  const taBuiltins = getTaBuiltins();
  const mathBuiltins = getMathBuiltins();
  const dateBuiltins = getDateBuiltins();
  const jsonBuiltins = getJsonBuiltins();
  const chartBuiltins = getChartBuiltins(chartData);

  const allBuiltins = [...taBuiltins, ...mathBuiltins, ...dateBuiltins, ...jsonBuiltins];

  // Track which deprecated builtins have already emitted a warning (once per run)
  const deprecatedWarned = new Set<string>();

  for (const builtin of allBuiltins) {
    const fullName = `${builtin.namespace}.${builtin.name}`;
    const guardedHandler = withArgGuard(builtin);
    if (builtin.deprecated) {
      const hint = builtin.deprecated;
      const wrappedFn: QSCallable = (args, ctx) => {
        if (!deprecatedWarned.has(fullName)) {
          deprecatedWarned.add(fullName);
          ctx.log(`[DEPRECATION] ${fullName}() is deprecated. ${hint}`, 3 /* WARN */);
        }
        return guardedHandler(args, ctx);
      };
      env.define(fullName, { kind: 'function', fn: wrappedFn }, 'const');
    } else {
      env.define(fullName, { kind: 'function', fn: guardedHandler }, 'const');
    }
  }

  // Chart builtins are registered under the chart.* namespace only
  for (const builtin of chartBuiltins) {
    const fullName = `${builtin.namespace}.${builtin.name}`;
    env.define(fullName, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
  }

  // Chart label builtins are registered under the chart.label.* namespace
  const chartLabelBuiltins = getChartLabelBuiltins(chartData);
  for (const builtin of chartLabelBuiltins) {
    const fullName = `${builtin.namespace}.${builtin.name}`;
    env.define(fullName, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
  }

  // Chart label style constants are registered as chart.label.style_*
  const chartLabelConstants = getChartLabelConstants();
  for (const { name, value } of chartLabelConstants) {
    env.define(name, { kind: 'string', value }, 'const');
  }


  // Register input builtins if registry is provided
  if (inputRegistry) {
    const inputBuiltins = createInputBuiltins(inputRegistry);
    for (const builtin of inputBuiltins) {
      const fullName = `${builtin.namespace}.${builtin.name}`;
      env.define(fullName, { kind: 'function', fn: withArgGuard(builtin) }, 'const');
    }
  }

  // Register strategy per-bar property defaults if engine is provided
  if (engine) {
    const constants = getStrategyConstants();
    for (const { name, value } of constants) {
      env.define(name, value, 'const');
    }
  }
}
