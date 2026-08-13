// ── QuantScript — Chart Namespace (Visualization Stubs) ───────────────────────
// Simplified chart data collection for rendering. OHLCV series setup is
// handled by DataFrame, not here.

import { qsNumber, qsString, qsNull, isNull } from '../environment.ts';
import type { Candle } from '../types.ts';
import { type BuiltinDef, createBuiltinFactory, strVal, numVal } from './types.ts';

const fn = createBuiltinFactory('chart');

// ── Chart Data Types ────────────────────────────────────────────────────────

export interface PlotData {
  id: string;
  title: string;
  values: number[];
  color?: string;
  colors?: (string | undefined)[];
  style?: string;
  pane?: string;
}

export interface HLineData {
  price: number;
  color?: string;
  title?: string;
  style?: string;
  pane?: string;
}

export interface ShapeData {
  x: number;
  y: number;
  style?: string;
  color?: string;
  size?: number;
  text?: string;
}

export interface BgColorData {
  id: string;
  title: string;
  colors: (string | undefined)[];
  pane?: string;
}

export interface FillData {
  plot1Id: string;
  plot2Id: string;
  color: string;
  title?: string;
}

export interface LabelData {
  x: number;
  y: number;
  text: string;
  color?: string;
  style?: string;
  pane?: string;
}

export interface ChartData {
  plots: PlotData[];
  hlines: HLineData[];
  shapes: ShapeData[];
  bgcolors: BgColorData[];
  fills: FillData[];
  labels: LabelData[];
  panes: string[];
  currentPane?: string;
}

export function createChartData(): ChartData {
  return { plots: [], hlines: [], shapes: [], bgcolors: [], fills: [], labels: [], panes: [], currentPane: undefined };
}

// ── Helpers (strVal and numVal imported from shared ./types.ts) ─────────────

// ── Chart Builtins ──────────────────────────────────────────────────────────

export function getChartBuiltins(chartData: ChartData): BuiltinDef[] {
  return [
    // chart.* is Pine Script-inspired and stays fully positional (like ta.*).
    fn('plot', (args, ctx) => {
      const source = args[0];
      const title = strVal(args[1], 'plot');
      const color = strVal(args[2]);

      // Style and pane can come from:
      //   1. Positional args: chart.plot(src, "title", "color", "histogram", "vol")
      //   2. Object literal: chart.plot(src, "title", "color", { style: "histogram" })
      let style: string | undefined;
      let explicitPane: string | undefined;

      const optsArg = args[3];
      if (optsArg && optsArg.kind === 'object') {
        style = strVal(optsArg.fields.get('style'));
        explicitPane = strVal(optsArg.fields.get('pane'));
      } else {
        style = strVal(args[3]);
      }
      if (!explicitPane && args[4]) explicitPane = strVal(args[4]);

      let plot = chartData.plots.find(p => p.id === title);
      if (!plot) {
        const pane = explicitPane || chartData.currentPane;
        plot = { id: title, title, values: [], colors: [], color, style, pane };
        chartData.plots.push(plot);
      }

      // Use frame-indexed assignment so plot.values[i] always corresponds
      // to bar index i. This is correct regardless of warmup skips, prepend
      // operations, or any other non-sequential iteration patterns.
      const val = numVal(source);
      const fi = ctx?.frameIndex ?? plot.values.length;
      plot.values[fi] = val ?? NaN;

      // Store per-bar color so the renderer can switch colors mid-series
      // (e.g. Supertrend direction changes from green to red).
      if (color) {
        if (!plot.colors) plot.colors = [];
        plot.colors[fi] = color;
      }

      return source ?? qsNull();
    }, ['source', 'title', 'color', 'style', 'pane']),

    fn('plotshape', (args, ctx) => {
      const series = args[0];
      const title = strVal(args[1], 'shape');
      const style = strVal(args[2]);
      const color = strVal(args[3]);
      const size = numVal(args[4]);
      const text = strVal(args[5]);

      // Only record shape when condition is truthy (boolean true or non-null/non-zero number)
      const isTruthy = series && series.kind !== 'null'
        && !(series.kind === 'boolean' && !series.value)
        && !(series.kind === 'number' && series.value === 0);

      if (isTruthy) {
        const val = numVal(series);
        if (val !== undefined) {
          // Use frame-indexed x coordinate for correct bar alignment
          const fi = ctx?.frameIndex ?? chartData.shapes.length;
          chartData.shapes.push({ x: fi, y: val, style, color, size, text });
        }
      }
      return series ?? qsNull();
    }, ['series', 'title', 'style', 'color', 'size', 'text']),

    fn('hline', (args) => {
      const price = numVal(args[0]);
      const title = strVal(args[1]);
      const color = strVal(args[2]);
      const style = strVal(args[3]);
      const explicitPane = strVal(args[4]);

      if (price !== undefined) {
        // Deduplicate: same title + price = same horizontal line (safe when called per-frame)
        const exists = chartData.hlines.some(h => h.title === title && h.price === price);
        if (!exists) {
          chartData.hlines.push({ price, color, title, style, pane: explicitPane || chartData.currentPane });
        }
      }
      return args[0] ?? qsNull();
    }, ['price', 'title', 'color', 'style', 'pane']),

    fn('bgcolor', (args, ctx) => {
      const color = strVal(args[0]);
      const title = strVal(args[1], 'bg');
      const explicitPane = strVal(args[2]);

      let bg = chartData.bgcolors.find(b => b.id === title);
      if (!bg) {
        bg = { id: title, title, colors: [], pane: explicitPane || chartData.currentPane };
        chartData.bgcolors.push(bg);
      }
      const fi = ctx?.frameIndex ?? bg.colors.length;
      if (color) bg.colors[fi] = color;
      return args[0] ?? qsNull();
    }, ['color', 'title', 'pane']),

    fn('fill', (args) => {
      const plot1Title = strVal(args[0]);
      const plot2Title = strVal(args[1]);
      const color = strVal(args[2], 'rgba(0,0,0,0.1)');
      const title = strVal(args[3]);

      if (plot1Title && plot2Title) {
        const exists = chartData.fills.some(
          f => f.plot1Id === plot1Title && f.plot2Id === plot2Title
        );
        if (!exists) {
          chartData.fills.push({ plot1Id: plot1Title, plot2Id: plot2Title, color, title });
        }
      }
      return qsNull();
    }, ['plot1', 'plot2', 'color', 'title']),

    fn('pane', (args) => {
      const name = strVal(args[0], 'default');
      if (!chartData.panes.includes(name)) {
        chartData.panes.push(name);
      }
      chartData.currentPane = name;
      return qsString(name);
    }, ['name']),
  ];
}

// ── Chart Label Namespace ─────────────────────────────────────────────────────────

const labelFn = createBuiltinFactory('chart.label');

/**
 * Get builtins for the chart.label.* namespace.
 * Provides chart.label.new() for creating text labels at specific bar/price locations.
 */
export function getChartLabelBuiltins(chartData: ChartData): BuiltinDef[] {
  return [
    // chart.label.* is Pine Script-inspired and stays fully positional.
    labelFn('new', (args, ctx) => {
      const x = numVal(args[0]);
      const y = numVal(args[1]);
      const text = strVal(args[2]);
      const color = strVal(args[3]);
      // Default style is label_up
      const style = strVal(args[4]) || 'label_up';

      if (x !== undefined && y !== undefined && text) {
        const pane = chartData.currentPane;
        chartData.labels.push({ x, y, text, color, style, pane });
      }

      return qsNull();
    }, ['x', 'y', 'text', 'color', 'style']),
  ];
}

/**
 * Get style constants for the chart.label.* namespace.
 * These are registered as chart.label.style_* constants.
 */
export function getChartLabelConstants(): Array<{ name: string; value: string }> {
  return [
    { name: 'chart.label.style_label_up', value: 'label_up' },
    { name: 'chart.label.style_label_down', value: 'label_down' },
    { name: 'chart.label.style_label_left', value: 'label_left' },
    { name: 'chart.label.style_label_right', value: 'label_right' },
    { name: 'chart.label.style_label_center', value: 'label_center' },
    { name: 'chart.label.style_label_flag', value: 'label_flag' },
    { name: 'chart.label.style_label_arrow_up', value: 'label_arrow_up' },
    { name: 'chart.label.style_label_arrow_down', value: 'label_arrow_down' },
    { name: 'chart.label.style_label_none', value: 'label_none' },
  ];
}

// ── Plot Pane Classification ──────────────────────────────────────────────────────

/**
 * Auto-classifies plots that lack an explicit pane assignment by comparing
 * their value range to the price range. Uses value-range heuristics to
 * prevent Y-axis contamination (e.g., RSI 0-100 squishing a 64k price chart).
 * Plots with no explicit pane and no valid values default to 'main'.
 */
export function classifyPlotPanes(chartData: ChartData, candles: Candle[]): void {
  // Compute price range from candles
  let priceMin = Infinity, priceMax = -Infinity;
  for (const c of candles) {
    priceMin = Math.min(priceMin, c.low);
    priceMax = Math.max(priceMax, c.high);
  }
  const priceRange = priceMax - priceMin;
  // Tolerance: use 20% of avg price level for large-price/small-range assets,
  // or the full price range for small-value synthetic data.
  const avgPrice = (priceMin + priceMax) / 2;
  const tolerance = Math.max(priceRange, avgPrice * 0.2);

  // Classify plots
  for (const plot of chartData.plots) {
    if (plot.pane !== undefined) continue; // already assigned

    const validValues = plot.values.filter(v => !isNaN(v));
    if (validValues.length === 0) {
      plot.pane = 'main';
      continue;
    }

    // Loop-based min/max: spreading 100k+ values into Math.min/max exceeds
    // the argument-count limit on long backtests (stack overflow).
    let plotMin = Infinity;
    let plotMax = -Infinity;
    for (const v of validValues) {
      if (v < plotMin) plotMin = v;
      if (v > plotMax) plotMax = v;
    }

    // Value-range heuristics to detect oscillators
    const isOscillator =
      plotMax < priceMin - tolerance ||        // entirely below price
      plotMin > priceMax + tolerance ||        // entirely above price
      (plotMin >= 0 && plotMax <= 100 && priceMin > 100); // 0-100 range with high prices

    plot.pane = isOscillator ? 'oscillator' : 'main';
  }

  // Classify hlines
  for (const hl of chartData.hlines) {
    if (hl.pane !== undefined) continue;
    if (hl.price < priceMin - tolerance ||
        hl.price > priceMax + tolerance ||
        (hl.price >= 0 && hl.price <= 100 && priceMin > 100)) {
      hl.pane = 'oscillator';
    } else {
      hl.pane = 'main';
    }
  }
}
