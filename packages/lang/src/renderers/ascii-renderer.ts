// ── QuantScript — ASCII Renderer (Terminal Dashboard) ───────────────────────────
// Renders an ASCII art OHLC candlestick chart with ANSI colors, plot line overlays,
// horizontal lines, legend, console output, and trading metrics table.
// Implements the Renderer (batch) interface.

import type { Renderer, ExecutionResult } from './types.ts';
import type { PlotData, HLineData } from '../builtins/chart.ts';
import { formatAnnualised } from '@quantscript/analytics';

// ── ANSI Color Helpers ──────────────────────────────────────────────────────────

const RESET = '\x1b[0m';
const GRAY = '\x1b[90m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[34m';
const MAGENTA = '\x1b[35m';
const CYAN = '\x1b[36m';
const BRIGHT_RED = '\x1b[91m';
const BRIGHT_CYAN = '\x1b[96m';
const BOLD = '\x1b[1m';

const PLOT_PALETTE = [YELLOW, MAGENTA, CYAN, GREEN, BLUE, BRIGHT_RED, '\x1b[96m', '\x1b[93m'];

/**
 * The terminal size source: `process.stdout` when there is one.
 *
 * The language barrel exports this renderer, so it is also in the playground's
 * browser bundle, where no terminal stream exists. Turbopack reported the direct
 * reads as "A Node.js API is used (process.stdout) which is not supported in the
 * Edge Runtime". Reading `process` through globalThis once keeps the behaviour
 * identical under Node and simply falls back to the default width/height
 * everywhere else.
 */
function terminalStream(): { columns?: number; rows?: number } | undefined {
  return (globalThis as { process?: { stdout?: { columns?: number; rows?: number } } }).process?.stdout;
}

const NAMED_COLORS: Record<string, string> = {
  red: RED, green: GREEN, yellow: YELLOW, blue: BLUE,
  magenta: MAGENTA, cyan: CYAN, white: '\x1b[37m', gray: GRAY, grey: GRAY,
  orange: YELLOW,
};

function namedColorToAnsi(color?: string): string {
  if (!color) return '';
  return NAMED_COLORS[color.toLowerCase()] ?? '';
}

function colorize(text: string, ansi: string): string {
  return `${ansi}${text}${RESET}`;
}

// ── Formatting Helpers ──────────────────────────────────────────────────────────

function formatPrice(price: number, width: number): string {
  const str = price >= 10000 ? price.toFixed(0) : price >= 100 ? price.toFixed(1) : price.toFixed(2);
  return str.padStart(width);
}

function formatDate(ts: number): string {
  const d = new Date(ts * 1000);
  return `${(d.getUTCMonth() + 1).toString().padStart(2, '0')}/${d.getUTCDate().toString().padStart(2, '0')}`;
}

function formatCurrency(val: number): string {
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);
  const formatted = abs >= 1000 ? abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : abs.toFixed(2);
  return `${sign}$${formatted}`;
}

function formatPct(val: number): string {
  return `${val.toFixed(1)}%`;
}

function colorForValue(val: number): string {
  return val >= 0 ? GREEN : RED;
}

// ── Grid Cell ───────────────────────────────────────────────────────────────────

interface Cell {
  char: string;
  color: string;
}

// ── AsciiRenderer ────────────────────────────────────────────────────────────────

export class AsciiRenderer implements Renderer {
  readonly name = 'ascii';
  readonly description = 'ASCII chart + text dashboard for terminal output';

  // ── Renderer (batch) ────────────────────────────────────────────────────────

  render(result: ExecutionResult): void {
    console.log(this.buildDashboard(result));
  }

  // ── Dashboard Builder ───────────────────────────────────────────────────────

  private buildDashboard(result: ExecutionResult): string {
    const sections: string[] = [];

    // Partition plots by pane
    const overlayPlots = result.chart.plots.filter(p => p.pane === 'main');
    const oscillatorPlots = result.chart.plots.filter(p => p.pane !== 'main');
    const overlayHlines = result.chart.hlines.filter(h => h.pane === 'main');
    const oscillatorHlines = result.chart.hlines.filter(h => h.pane !== 'main');

    sections.push(this.buildHeader(result));
    sections.push(this.buildChart(result, overlayPlots, overlayHlines));

    const overlayLegend = this.buildLegend(overlayPlots);
    if (overlayLegend) sections.push(overlayLegend);

    // Oscillator pane
    if (oscillatorPlots.length > 0) {
      sections.push(this.buildOscillatorChart(result, oscillatorPlots, oscillatorHlines));
      const oscLegend = this.buildLegend(oscillatorPlots, 'Oscillators');
      if (oscLegend) sections.push(oscLegend);
    }

    const consoleSection = this.buildConsoleOutput(result.console.stdout, result.console.stderr);
    if (consoleSection) sections.push(consoleSection);

    if (result.trading) {
      sections.push(this.buildTradingMetrics(result.trading));
    }

    return sections.join('\n');
  }

  // ── Header ──────────────────────────────────────────────────────────────────

  private buildHeader(result: ExecutionResult): string {
    const w = this.getTerminalWidth();
    const m = result.metadata;
    const inner = ` ${m.name} [${m.mode}] | v${m.specVersion} | ${result.candles.length} bars | ${result.executionTimeMs.toFixed(1)}ms `;
    const padLen = Math.max(0, w - inner.length - 2);
    const leftPad = 3;
    const rightPad = padLen - leftPad;

    const top = `${GRAY}┌───${'─'.repeat(Math.max(0, w - 4))}┐${RESET}`;
    const mid = `${GRAY}│${RESET}${colorize('───', BRIGHT_CYAN)}${colorize(inner, `${BOLD}${BRIGHT_CYAN}`)}${'─'.repeat(Math.max(0, rightPad))}${GRAY}│${RESET}`;
    const bot = `${GRAY}└───${'─'.repeat(Math.max(0, w - 4))}┘${RESET}`;

    return `${top}\n${mid}\n${bot}`;
  }

  // ── ASCII Chart (Main Price Pane) ───────────────────────────────────────────

  private buildChart(result: ExecutionResult, plots: PlotData[], hlines: HLineData[]): string {
    const candles = result.candles;

    if (candles.length === 0) {
      return this.wrapSection('Chart', '  No data  ');
    }

    const termW = this.getTerminalWidth();
    const termH = this.getTerminalHeight();

    // Compute left margin width from price range (candles + overlay plots only)
    let priceMin = Infinity, priceMax = -Infinity;
    for (const c of candles) {
      priceMin = Math.min(priceMin, c.low);
      priceMax = Math.max(priceMax, c.high);
    }
    for (const plot of plots) {
      for (const v of plot.values) {
        if (!isNaN(v)) {
          priceMin = Math.min(priceMin, v);
          priceMax = Math.max(priceMax, v);
        }
      }
    }
    for (const hl of hlines) {
      priceMin = Math.min(priceMin, hl.price);
      priceMax = Math.max(priceMax, hl.price);
    }

    // Guard against zero range
    if (priceMin === priceMax) { priceMin -= 1; priceMax += 1; }
    const padding = (priceMax - priceMin) * 0.05;
    priceMin -= padding;
    priceMax += padding;
    const priceRange = priceMax - priceMin;

    const labelWidth = Math.max(formatPrice(priceMax, 0).length, formatPrice(priceMin, 0).length) + 1;
    const leftMargin = labelWidth + 2; // label + separator char + space
    const chartWidth = Math.max(10, termW - leftMargin - 2);
    const chartRows = Math.min(candles.length, Math.max(6, termH - 12));

    // Visible window
    const startIdx = Math.max(0, candles.length - chartWidth);
    const visible = candles.slice(startIdx);
    const visibleCount = visible.length;

    // Price-to-row mapping
    const priceToRow = (price: number): number => {
      const normalized = (price - priceMin) / priceRange;
      return chartRows - 1 - Math.round(normalized * (chartRows - 1));
    };

    // Build grid
    const grid: Cell[][] = Array.from({ length: chartRows }, () =>
      Array.from({ length: visibleCount }, () => ({ char: ' ', color: '' }))
    );

    // Layer 1+2: Candlesticks
    for (let col = 0; col < visibleCount; col++) {
      const c = visible[col];
      const isUp = c.close >= c.open;
      const color = isUp ? GREEN : RED;
      const highRow = priceToRow(c.high);
      const lowRow = priceToRow(c.low);
      const bodyTop = priceToRow(Math.max(c.open, c.close));
      const bodyBot = priceToRow(Math.min(c.open, c.close));

      // Wick
      for (let r = highRow; r <= lowRow; r++) {
        grid[r][col] = { char: '│', color };
      }

      // Body
      if (bodyTop === bodyBot) {
        // Doji
        grid[bodyTop][col] = { char: '─', color };
      } else {
        for (let r = bodyTop; r <= bodyBot; r++) {
          grid[r][col] = { char: '█', color };
        }
      }
    }

    // Layer 3: Plot lines
    let plotColorIdx = 0;
    for (const plot of plots) {
      const ansi = namedColorToAnsi(plot.color) || PLOT_PALETTE[plotColorIdx % PLOT_PALETTE.length];
      plotColorIdx++;

      const values = plot.values.slice(startIdx);
      for (let col = 0; col < values.length && col < visibleCount; col++) {
        const v = values[col];
        if (isNaN(v)) continue;
        const row = priceToRow(v);
        if (row < 0 || row >= chartRows) continue;
        if (grid[row][col].char !== ' ') continue;
        grid[row][col] = {
          char: '●',
          color: ansi,
        };
      }
    }

    // Layer 4: Horizontal lines
    for (const hl of hlines) {
      const row = priceToRow(hl.price);
      if (row < 0 || row >= chartRows) continue;
      const hlColor = namedColorToAnsi(hl.color) || GRAY;
      for (let col = 0; col < visibleCount; col++) {
        if (grid[row][col].char === ' ') {
          grid[row][col] = { char: '●', color: hlColor };
        }
      }
    }

    // Y-axis price labels
    const labelCount = Math.min(6, chartRows);
    const labelRows = new Set<number>();
    const labelPrices = new Map<number, number>();
    for (let i = 0; i < labelCount; i++) {
      const row = Math.round(i / (labelCount - 1) * (chartRows - 1));
      const price = priceMax - (i / (labelCount - 1)) * priceRange;
      labelRows.add(row);
      labelPrices.set(row, price);
    }

    // Render grid to strings
    const lines: string[] = [];
    const topBorder = `${GRAY}┌${'─'.repeat(leftMargin - 1)}┬${'─'.repeat(visibleCount)}┐${RESET}`;
    lines.push(topBorder);

    for (let r = 0; r < chartRows; r++) {
      let line = '';

      // Y-axis label
      if (labelPrices.has(r)) {
        const priceStr = formatPrice(labelPrices.get(r)!, labelWidth);
        line += `${GRAY}${priceStr} ┤${RESET}`;
      } else {
        line += `${' '.repeat(labelWidth)} ${GRAY}│${RESET}`;
      }

      // Grid cells
      for (let col = 0; col < visibleCount; col++) {
        const cell = grid[r][col];
        if (cell.color) {
          line += colorize(cell.char, cell.color);
        } else {
          line += cell.char;
        }
      }

      line += ` ${GRAY}│${RESET}`;
      lines.push(line);
    }

    // X-axis
    const xAxisLine = `${GRAY}${' '.repeat(labelWidth)} └${'─'.repeat(visibleCount)}→${RESET}`;
    lines.push(xAxisLine);

    // Date labels
    const dateInterval = Math.max(1, Math.floor(visibleCount / 6));
    let dateLine = ' '.repeat(labelWidth + 2);
    for (let col = 0; col < visibleCount; col++) {
      if (col % dateInterval === 0) {
        const label = formatDate(visible[col].time);
        dateLine += label;
        col += label.length - 1;
      } else {
        dateLine += ' ';
      }
    }
    lines.push(colorize(dateLine, GRAY));

    // Bottom border
    lines.push(`${GRAY}└${'─'.repeat(leftMargin - 1)}┴${'─'.repeat(visibleCount)}┘${RESET}`);

    return lines.join('\n');
  }

  // ── ASCII Oscillator Chart ────────────────────────────────────────────────────

  private buildOscillatorChart(result: ExecutionResult, plots: PlotData[], hlines: HLineData[]): string {
    const candles = result.candles;
    if (plots.length === 0 || candles.length === 0) return '';

    const termW = this.getTerminalWidth();
    const termH = this.getTerminalHeight();

    // Compute oscillator value range
    let oscMin = Infinity, oscMax = -Infinity;
    for (const plot of plots) {
      for (const v of plot.values) {
        if (!isNaN(v)) {
          oscMin = Math.min(oscMin, v);
          oscMax = Math.max(oscMax, v);
        }
      }
    }
    for (const hl of hlines) {
      oscMin = Math.min(oscMin, hl.price);
      oscMax = Math.max(oscMax, hl.price);
    }

    if (oscMin === oscMax) { oscMin -= 1; oscMax += 1; }
    const padding = (oscMax - oscMin) * 0.05;
    oscMin -= padding;
    oscMax += padding;
    const oscRange = oscMax - oscMin;

    const labelWidth = Math.max(formatPrice(oscMax, 0).length, formatPrice(oscMin, 0).length) + 1;
    const leftMargin = labelWidth + 2;
    const chartWidth = Math.max(10, termW - leftMargin - 2);
    const chartRows = Math.max(4, Math.floor(termH * 0.2)); // ~20% of terminal height

    // Visible window (same as main chart)
    const startIdx = Math.max(0, candles.length - chartWidth);
    const visibleCount = Math.min(candles.length, chartWidth);

    const priceToRow = (price: number): number =>
      chartRows - 1 - Math.round(((price - oscMin) / oscRange) * (chartRows - 1));

    // Build grid
    const grid: Cell[][] = Array.from({ length: chartRows }, () =>
      Array.from({ length: visibleCount }, () => ({ char: ' ', color: '' }))
    );

    // Plot lines
    let plotColorIdx = 0;
    for (const plot of plots) {
      const ansi = namedColorToAnsi(plot.color) || PLOT_PALETTE[plotColorIdx % PLOT_PALETTE.length];
      plotColorIdx++;

      const values = plot.values.slice(startIdx);
      for (let col = 0; col < values.length && col < visibleCount; col++) {
        const v = values[col];
        if (isNaN(v)) continue;
        const row = priceToRow(v);
        if (row < 0 || row >= chartRows) continue;
        if (grid[row][col].char !== ' ') continue;
        grid[row][col] = {
          char: '●',
          color: ansi,
        };
      }
    }

    // Horizontal lines
    for (const hl of hlines) {
      const row = priceToRow(hl.price);
      if (row < 0 || row >= chartRows) continue;
      const hlColor = namedColorToAnsi(hl.color) || GRAY;
      for (let col = 0; col < visibleCount; col++) {
        if (grid[row][col].char === ' ') {
          grid[row][col] = { char: '●', color: hlColor };
        }
      }
    }

    // Y-axis labels
    const labelCount = Math.min(4, chartRows);
    const labelPrices = new Map<number, number>();
    for (let i = 0; i < labelCount; i++) {
      const row = Math.round(i / (labelCount - 1) * (chartRows - 1));
      const price = oscMax - (i / (labelCount - 1)) * oscRange;
      labelPrices.set(row, price);
    }

    // Render grid to strings
    const lines: string[] = [];
    const topBorder = `${GRAY}┌${'─'.repeat(leftMargin - 1)}┬${'─'.repeat(visibleCount)}┐${RESET}`;
    lines.push(topBorder);

    for (let r = 0; r < chartRows; r++) {
      let line = '';
      if (labelPrices.has(r)) {
        const priceStr = formatPrice(labelPrices.get(r)!, labelWidth);
        line += `${GRAY}${priceStr} ┤${RESET}`;
      } else {
        line += `${' '.repeat(labelWidth)} ${GRAY}│${RESET}`;
      }

      for (let col = 0; col < visibleCount; col++) {
        const cell = grid[r][col];
        if (cell.color) {
          line += colorize(cell.char, cell.color);
        } else {
          line += cell.char;
        }
      }
      line += ` ${GRAY}│${RESET}`;
      lines.push(line);
    }

    lines.push(`${GRAY}${' '.repeat(labelWidth)} └${'─'.repeat(visibleCount)}→${RESET}`);
    lines.push(`${GRAY}└${'─'.repeat(leftMargin - 1)}┴${'─'.repeat(visibleCount)}┘${RESET}`);

    return lines.join('\n');
  }

  // ── Legend ───────────────────────────────────────────────────────────────────

  private buildLegend(plots: PlotData[], title?: string): string | null {
    if (plots.length === 0) return null;

    let line = title ? `  ${title}: ` : '  ';
    let plotIdx = 0;
    for (const plot of plots) {
      const ansi = namedColorToAnsi(plot.color) || PLOT_PALETTE[plotIdx % PLOT_PALETTE.length];
      plotIdx++;

      // Find last non-NaN value
      let lastVal = NaN;
      for (let i = plot.values.length - 1; i >= 0; i--) {
        if (!isNaN(plot.values[i])) { lastVal = plot.values[i]; break; }
      }
      const valStr = isNaN(lastVal) ? 'n/a' : lastVal.toFixed(2);

      if (plotIdx > 1) line += '  ';
      line += colorize(`${plot.title}: ${valStr}`, ansi);
    }

    return line;
  }

  // ── Console Output ──────────────────────────────────────────────────────────

  private buildConsoleOutput(stdout: string[], stderr: string[]): string | null {
    if (stdout.length === 0 && stderr.length === 0) return null;

    const MAX_LINES = 10;
    const allLines = [
      ...stdout.map(l => ({ text: l, isError: false })),
      ...stderr.map(l => ({ text: l, isError: true })),
    ];

    let displayLines = allLines;
    if (allLines.length > MAX_LINES) {
      const first5 = allLines.slice(0, 5);
      const last5 = allLines.slice(-5);
      const skipped = allLines.length - 10;
      displayLines = [
        ...first5,
        { text: `... (${skipped} more lines)`, isError: false },
        ...last5,
      ];
    }

    const inner = displayLines.map(l =>
      l.isError ? colorize(`  ! ${l.text}`, RED) : `  ${l.text}`
    ).join('\n');

    return this.wrapSection('Console Output', inner);
  }

  // ── Trading Metrics ────────────────────────────────────────────────────────

  private buildTradingMetrics(trading: { metrics: import('../trading/types.ts').PerformanceMetrics; initialCapital: number; finalEquity: number }): string {
    const m = trading.metrics;
    const termW = this.getTerminalWidth();
    const colW = Math.floor((termW - 6) / 2);

    const row = (label1: string, val1: string, color1: string, label2: string, val2: string, color2: string): string => {
      const left = `  ${label1.padEnd(16)} ${colorize(val1.padStart(colW - 18), color1)}`;
      const right = `${label2.padEnd(16)} ${colorize(val2.padStart(colW - 18), color2)}`;
      return `${left}  ${right}`;
    };

    const lines = [
      row('Total trades', String(m.totalTrades), '', 'Win rate', formatPct(m.winRate), colorForValue(m.winRate - 50)),
      row('Net profit', formatCurrency(m.netProfit), colorForValue(m.netProfit), 'Max drawdown', formatCurrency(m.maxDrawdownClosed), colorForValue(m.maxDrawdownClosed)),
      row('Profit factor', m.profitFactor.toFixed(2), colorForValue(m.profitFactor - 1), 'Sharpe ratio', formatAnnualised(m.sharpeRatio != null ? m.sharpeRatio.toFixed(3) : null, m.annualisationStatus), colorForValue(m.sharpeRatio ?? 0)),
      row('Avg win', formatCurrency(m.avgWin), colorForValue(m.avgWin), 'Avg loss', formatCurrency(m.avgLoss), colorForValue(m.avgLoss)),
      row('Largest win', formatCurrency(m.largestWin), colorForValue(m.largestWin), 'Largest loss', formatCurrency(m.largestLoss), colorForValue(m.largestLoss)),
      row('Expectancy', formatCurrency(m.expectancy), colorForValue(m.expectancy), 'Net profit %', formatPct(m.netProfitPercent), colorForValue(m.netProfitPercent)),
    ];

    return this.wrapSection('Trading Metrics', lines.join('\n'));
  }

  // ── Section Wrapper ─────────────────────────────────────────────────────────

  private wrapSection(title: string, content: string): string {
    const w = this.getTerminalWidth();
    const titleStr = `─── ${title} `;
    const topPad = Math.max(0, w - titleStr.length - 3);
    const top = `${GRAY}┌${titleStr}${'─'.repeat(topPad)}┐${RESET}`;
    const bot = `${GRAY}└${'─'.repeat(Math.max(0, w - 2))}┘${RESET}`;

    const contentLines = content.split('\n');
    const padded = contentLines.map(line => {
      // Strip ANSI for length calculation
      const stripped = line.replace(/\x1b\[[0-9;]*m/g, '');
      const padLen = Math.max(0, w - stripped.length - 2);
      return `${GRAY}│${RESET}${line}${' '.repeat(padLen)}${GRAY}│${RESET}`;
    }).join('\n');

    return `${top}\n${padded}\n${bot}`;
  }

  // ── Terminal Sizing ─────────────────────────────────────────────────────────

  private getTerminalWidth(): number {
    return Math.max(40, terminalStream()?.columns || 80);
  }

  private getTerminalHeight(): number {
    return Math.max(12, terminalStream()?.rows || 24);
  }
}
