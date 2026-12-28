// ── QuantScript Playground — Canvas Chart Panel ────────────────────────
// Event-driven chart renderer: subscribes to FrameModel events to render
// OHLC candlesticks, plot lines, hlines, trade markers, and legend on an
// HTML5 canvas. Supports TradingView-style multi-pane layout: main price
// chart on top, oscillator pane below with independent Y-axis scale.
// Adapted from CandleScript's ChartPanel design.

import type {
  ScriptMetadata, TradeEvent, Candle, FrameModel,
  CandleChangeType, FrameUpdatePayload, FillData, LabelData, BgColorData,
} from '@quantscript/lang';

// ── Color Palette ───────────────────────────────────────────────────────

const COLORS = {
  bg: '#0d1117',
  grid: '#30363d',
  textPrimary: '#c9d1d9',
  textSecondary: '#8b949e',
  upCandle: '#3fb950',
  downCandle: '#f85149',
  upCandleFill: '#3fb950',
  downCandleFill: '#f85149',
  divider: '#484f58',
};

const PLOT_COLORS = ['#2962ff', '#ff6d00', '#e040fb', '#00bcd4', '#ff1744'];

const TV_MARKER_COLORS = { buy: '#2962ff', sell: '#f23645', exit: '#c06bff' };
const MARKER_ARROW = { width: 10, height: 12 };
const utcDateTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
});
const signedNumber = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
});
const signedPercent = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
});
const plainNumber = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function fmtQty(v: number): string {
  if (!isFinite(v)) return String(v);
  const s = v.toFixed(8).replace(/\.?0+$/, '');
  return s === '' || s === '-0' ? '0' : s;
}

// ── Layout Constants ────────────────────────────────────────────────────

const MARGIN = { left: 60, right: 20, top: 20, bottom: 30 };
const DEFAULT_MAIN_PANE_RATIO = 0.70;
const PANE_GAP = 4;
const DIVIDER_HIT = 6; // px hit area for divider drag
const MIN_CANDLE_STEP = 3; // minimum px per candle; below this, auto-fit caps visible bars
const DEFAULT_VISIBLE_BARS = 100; // default zoom level (bars visible), only changed by mouse wheel

// ── Price Formatting ────────────────────────────────────────────────────
// Format a price value to 6 significant digits so that forex pairs like
// EURUSD (1.1xxxx) show meaningful precision on the y-axis and tooltips.
function fmtPrice(v: number): string {
  if (!isFinite(v)) return String(v);
  if (v === 0) return '0';
  return v.toPrecision(6);
}

// ── Pane Rectangle ──────────────────────────────────────────────────────

interface PaneRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface TradeMarkerRender {
  eventIndex: number;
  event: TradeEvent;
  long: boolean;
  role: 'entry' | 'exit';
  orderSide: 'buy' | 'sell';
  color: string;
  key: string;
  anchorX: number;
  anchorY: number;
}

// ── Viewport Scroll-End Event ─────────────────────────────────────────────
// Emitted when the user finishes panning and the viewport is near the left
// edge, signalling that the consumer may want to load more historical data.

export interface ViewportScrollEndEvent {
  /** Timestamp (epoch seconds) of the leftmost visible candle. */
  beforeTimestamp: number;
  /** Number of currently visible candles — a hint for how many to fetch. */
  visibleCount: number;
  /** Whether the viewport is anchored at the live (right) edge. */
  isAtLiveEdge: boolean;
}

// ── ChartPanel ──────────────────────────────────────────────────────────

export class ChartPanel {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private container: HTMLElement;
  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private needsDraw = false;

  // Data accumulated from FrameModel events
  private metadata: ScriptMetadata | null = null;
  private candles: Candle[] = [];
  private plotSeries = new Map<string, number[]>();
  private trades: TradeEvent[] = [];

  // Pane-classified storage (populated in applyModelData)
  private overlayPlots = new Map<string, number[]>();
  private overlayPlotColors = new Map<string, string>();
  private overlayPlotPerBarColors = new Map<string, (string | undefined)[]>();
  private overlayHlines: { price: number; color?: string; title?: string }[] = [];
  private overlayFills: FillData[] = [];

  private oscillatorPlots = new Map<string, number[]>();
  private oscillatorPlotColors = new Map<string, string>();
  private oscillatorPlotStyles = new Map<string, string>();
  private oscillatorPlotPerBarColors = new Map<string, (string | undefined)[]>();
  private oscillatorHlines: { price: number; color?: string; title?: string }[] = [];
  private oscillatorFills: FillData[] = [];

  private overlayPlotStyles = new Map<string, string>();
  private hasOscillators = false;

  /** Whether the editor holds a script — the empty state must not tell someone
   *  with nothing to run to press Run. */
  private hasCode = false;

  // Labels from chart.label.new()
  private labels: LabelData[] = [];

  // Background colors from chart.bgcolor()
  private bgColors: BgColorData[] = [];

  // Adjustable pane ratio (0..1, fraction of chart height for main pane)
  private mainPaneRatio = DEFAULT_MAIN_PANE_RATIO;
  private dividerY = 0; // last computed divider Y in canvas coords
  private isDividerHovered = false;
  private isDraggingDivider = false;

  // ── Viewport State ──────────────────────────────────────────────────────
  // TradingView-style horizontal panning: drag to scroll, wheel to zoom.
  private viewportOffset: number = 0;       // bars scrolled back from right edge (0 = live)
  private visibleBarCount: number = 0;      // 0 = use default (DEFAULT_VISIBLE_BARS); set by mouse wheel
  private prevCandleCount: number = 0;      // track candle count to detect appends
  private tradeFocus: { time: number; label: string }[] | null = null;
  private tradeMarkers: TradeMarkerRender[] = [];
  private hoveredTradeKey: string | null = null;
  private tradeTooltipLayer: HTMLDivElement | null = null;
  private isPanning: boolean = false;
  private panStartX: number = 0;
  private panStartOffset: number = 0;
  private isLoadingHistory: boolean = false;
  private lastFetchTime: number = 0;

  // Historical data fetch callback — called when user pans to left edge
  private onFetchHistory: ((beforeTs: number, count: number, firstOpenPrice?: number) => Promise<Candle[] | null>) | null = null;

  // Event emitter for viewport scroll-end (external consumers can subscribe)
  private scrollEndListeners: Array<(event: ViewportScrollEndEvent) => void> = [];

  // ── Crosshair & Tooltip State ──────────────────────────────────────────
  private mouseX: number = -1;
  private mouseY: number = -1;
  private hoveredCandleIndex: number = -1;
  private isMouseOver: boolean = false;

  // Cached layout for hit-testing (go-live button, etc.)
  private cachedLayout: {
    displayStart: number; displayEnd: number;
    candleStep: number; chartLeft: number; chartRight: number;
    chartTop: number; mainBottom: number;
  } | null = null;

  // Computed layout
  private width = 0;
  private height = 0;
  private dpr = 1;

  constructor(container: HTMLElement) {
    this.container = container;
    this.canvas = container.querySelector('canvas') || document.createElement('canvas');
    if (!this.canvas.parentElement) container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.style.cursor = 'crosshair';

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);
    this.handleResize();

    // Load saved pane ratio
    const saved = localStorage.getItem('qs-chart-pane-ratio');
    if (saved) {
      const v = parseFloat(saved);
      if (!isNaN(v) && v > 0.15 && v < 0.90) this.mainPaneRatio = v;
    }

    // Divider drag handlers
    this.canvas.addEventListener('mousedown', this.onDividerMouseDown);
    this.canvas.addEventListener('mousemove', this.onDividerMouseMove);
    document.addEventListener('mouseup', this.onDividerMouseUp);

    // Viewport pan/zoom handlers
    this.canvas.addEventListener('mousedown', this.onPanMouseDown);
    this.canvas.addEventListener('mousemove', this.onPanMouseMove);
    document.addEventListener('mouseup', this.onPanMouseUp);
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });

    // Crosshair tooltip handlers
    this.canvas.addEventListener('mousemove', this.onCrosshairMouseMove);
    this.canvas.addEventListener('mouseleave', this.onCrosshairMouseLeave);

    this.drawEmpty();
  }

  // ── FrameModel Subscription ─────────────────────────────────────────

  /** Reset all overlay/plot state to prepare for a fresh data load or execution. */
  resetOverlayState(): void {
    this.plotSeries = new Map();
    this.trades = [];
    this.tradeMarkers = [];
    this.clearTradeMarkerHover();
    this.overlayPlots = new Map();
    this.overlayPlotColors = new Map();
    this.overlayPlotPerBarColors = new Map();
    this.overlayPlotStyles = new Map();
    this.overlayHlines = [];
    this.overlayFills = [];
    this.oscillatorPlots = new Map();
    this.oscillatorPlotColors = new Map();
    this.oscillatorPlotPerBarColors = new Map();
    this.oscillatorPlotStyles = new Map();
    this.oscillatorHlines = [];
    this.oscillatorFills = [];
    this.labels = [];
    this.bgColors = [];
    this.hasOscillators = false;
    this.metadata = null;
  }

  /**
   * Subscribe to FrameModel events for self-rendering.
   * Handles all event types: candles, execution-start, frame-update,
   * execution-end, and clear. Uses rAF batching via scheduleRedraw().
   */
  subscribeToModel(model: FrameModel): void {
    model.subscribe((event, m, payload) => {
      switch (event) {
        case 'candles': {
          const p = payload as { type: CandleChangeType; updates?: number; newCount?: number } | undefined;
          // Full data replacement (fetch / window / symbol change): clear stale
          // overlays and start at the latest bar — an old pan offset could point
          // past the new series and leave the user staring at an empty chart.
          if (p?.type === 'set') {
            this.resetOverlayState();
            this.resetViewport();
          }
          const newCount = (m.input.series?.candles ?? []).length;
          const appended = newCount - this.prevCandleCount;
          // When not at live edge and candles are appended, increase viewportOffset
          // to keep the viewport fixed (prevent shifting)
          if (appended > 0 && this.viewportOffset > 0) {
            this.viewportOffset += appended;
          }
          this.prevCandleCount = newCount;
          this.candles = m.input.series?.candles ?? [];
          this.scheduleRedraw();
          break;
        }
        case 'execution-start': {
          this.tradeFocus = null;
          this.metadata = m.state.scriptMetadata;
          this.resetOverlayState();
          this.scheduleRedraw();
          break;
        }
        case 'frame-update': {
          const frameIndex = (payload as FrameUpdatePayload | undefined)?.frameIndex;
          if (frameIndex === undefined) break;
          for (const plot of m.outputs.chart.plots) {
            if (frameIndex < plot.values.length) {
              if (!this.plotSeries.has(plot.title)) {
                this.plotSeries.set(plot.title, []);
              }
              // Use frame-indexed assignment to keep plotSeries aligned
              // with bar indices (not call order). Handles warmup skips
              // and prepend correctly.
              this.plotSeries.get(plot.title)![frameIndex] = plot.values[frameIndex];
            }
          }
          this.trades = [...m.outputs.trades];
          this.scheduleRedraw();
          break;
        }
        case 'execution-end': {
          this.applyModelData(m);
          break;
        }
        case 'clear': {
          this.clear();
          break;
        }
      }
    });
  }

  // ── FrameModel Rendering ─────────────────────────────────────────────

  /**
   * Apply full model data to the chart (used by execution-end handler
   * and the deprecated setModel method).
   */
  private applyModelData(model: Readonly<FrameModel>): void {
    // Populate candles
    this.candles = model.input.series?.candles ?? [];

    // Reset all overlay state
    this.resetOverlayState();
    this.trades = model.outputs.trades ? [...model.outputs.trades] : [];

    if (model.state.executionState === 'idle' || !model.state.scriptMetadata) {
      // Raw candle mode — no overlays to render
      this.metadata = null;
      this.scheduleRedraw();
      return;
    }

    // Full overlay mode — rebuild plotSeries from model.outputs.chart
    this.metadata = model.state.scriptMetadata;

    // Rebuild flat plotSeries from ChartData plots
    for (const plot of model.outputs.chart.plots) {
      this.plotSeries.set(plot.title, [...plot.values]);
    }

    // Classify plots by pane
    for (const plot of model.outputs.chart.plots) {
      const isOsc = plot.pane !== 'main';
      if (isOsc) this.hasOscillators = true;

      const target = isOsc ? this.oscillatorPlots : this.overlayPlots;
      const colorTarget = isOsc ? this.oscillatorPlotColors : this.overlayPlotColors;
      const styleTarget = isOsc ? this.oscillatorPlotStyles : this.overlayPlotStyles;
      const perBarColorTarget = isOsc ? this.oscillatorPlotPerBarColors : this.overlayPlotPerBarColors;

      if (plot.color) colorTarget.set(plot.title, plot.color);
      if (plot.style) styleTarget.set(plot.title, plot.style);
      if (plot.colors) perBarColorTarget.set(plot.title, [...plot.colors]);
      const values = this.plotSeries.get(plot.title);
      if (values) target.set(plot.title, values);
    }

    // Classify hlines
    for (const hl of model.outputs.chart.hlines) {
      const isOsc = hl.pane !== 'main';
      const target = isOsc ? this.oscillatorHlines : this.overlayHlines;
      target.push({ price: hl.price, color: hl.color, title: hl.title });
    }

    // Classify fills by pane of their first plot
    for (const fill of model.outputs.chart.fills) {
      const plot1 = model.outputs.chart.plots.find(p => p.id === fill.plot1Id);
      const isOsc = plot1?.pane !== 'main';
      if (isOsc) this.oscillatorFills.push(fill);
      else this.overlayFills.push(fill);
    }

    // Extract labels
    this.labels = [...model.outputs.chart.labels];

    // Extract background colors
    this.bgColors = [...model.outputs.chart.bgcolors];

    this.scheduleRedraw();
  }

  /** @deprecated Use subscribeToModel instead. */
  setModel(model: Readonly<FrameModel>): void {
    if (model.state.executionState === 'running') return;
    this.applyModelData(model);
  }

  // ── Resize Handling ─────────────────────────────────────────────────

  private handleResize(): void {
    const rect = this.container.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
    this.dpr = window.devicePixelRatio || 1;

    this.canvas.width = this.width * this.dpr;
    this.canvas.height = this.height * this.dpr;
    this.canvas.style.width = this.width + 'px';
    this.canvas.style.height = this.height + 'px';
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.scheduleRedraw();
  }

  // ── Draw Pipeline ───────────────────────────────────────────────────

  private scheduleRedraw(): void {
    if (this.needsDraw) return;
    this.needsDraw = true;
    this.rafId = requestAnimationFrame(() => {
      this.needsDraw = false;
      this.draw();
    });
  }

  /** Tell the panel whether a script is loaded (changes the empty-state copy). */
  setHasCode(has: boolean): void {
    if (this.hasCode === has) return;
    this.hasCode = has;
    this.scheduleRedraw();
  }

  private drawEmpty(): void {
    const ctx = this.ctx;
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '13px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const message = this.hasCode
      ? 'No candles loaded — choose a source in the chart header'
      : 'No candles loaded';
    ctx.fillText(message, this.width / 2, this.height / 2);
  }

  /** Clear all chart data and show empty state. */
  clear(): void {
    this.tradeFocus = null;
    this.tradeMarkers = [];
    this.clearTradeMarkerHover();
    this.metadata = null;
    this.candles = [];
    this.plotSeries.clear();
    this.trades = [];
    this.overlayPlots.clear();
    this.overlayPlotColors.clear();
    this.overlayPlotPerBarColors.clear();
    this.overlayPlotStyles.clear();
    this.overlayHlines = [];
    this.overlayFills = [];
    this.oscillatorPlots.clear();
    this.oscillatorPlotColors.clear();
    this.oscillatorPlotPerBarColors.clear();
    this.oscillatorPlotStyles.clear();
    this.oscillatorHlines = [];
    this.oscillatorFills = [];
    this.labels = [];
    this.bgColors = [];
    this.hasOscillators = false;
    this.viewportOffset = 0;
    this.visibleBarCount = 0;
    this.prevCandleCount = 0;
    this.cachedLayout = null;
    this.drawEmpty();
  }

  // ── Viewport Public API ─────────────────────────────────────────────────

  /** Snap viewport back to the live (right) edge. */
  resetViewport(): void {
    this.tradeFocus = null;
    this.clearTradeMarkerHover();
    this.viewportOffset = 0;
    this.visibleBarCount = DEFAULT_VISIBLE_BARS; // fixed default zoom level — only mouse wheel changes this
    this.prevCandleCount = 0; // reset candle count tracker
    this.canvas.style.cursor = 'crosshair';
    this.scheduleRedraw();
  }

  focusTradeCandle(time: number, label: string): boolean {
    return this.focusTradeCandles([{ time, label }]);
  }

  /** Centre the viewport on one or more candles and highlight each with a
   *  labelled vertical line (a closed trade locates its entry and exit). */
  focusTradeCandles(targets: { time: number; label: string }[]): boolean {
    const located = targets
      .map(target => ({ target, index: this.candles.findIndex(candle => candle.time === target.time) }))
      .filter(entry => entry.index >= 0);
    if (located.length === 0) return false;
    const size = Math.min(this.candles.length, this.visibleBarCount || DEFAULT_VISIBLE_BARS);
    const first = Math.min(...located.map(entry => entry.index));
    const last = Math.max(...located.map(entry => entry.index));
    const span = last - first + 1;
    // Keep both ends on screen when the trade fits; otherwise anchor on the entry.
    const focusIndex = span <= size ? Math.floor((first + last) / 2) : first;
    const edge = Math.min(this.candles.length, Math.max(size, focusIndex + Math.ceil(size / 2)));
    this.tradeFocus = located.map(({ target }) => ({ time: target.time, label: target.label }));
    this.setViewportState(this.candles.length - edge, size);
    return true;
  }

  /** Whether the viewport is showing the live (rightmost) edge. */
  isAtLiveEdge(): boolean {
    return this.viewportOffset === 0;
  }

  /** Set how many bars are visible (0 = use default). */
  setVisibleBarCount(count: number): void {
    this.visibleBarCount = Math.max(0, count);
    this.viewportOffset = 0;
    this.scheduleRedraw();
  }

  /** Get current viewport state (for save/restore across re-executions). */
  getViewportState(): { offset: number; visibleBars: number } {
    return { offset: this.viewportOffset, visibleBars: this.visibleBarCount };
  }

  /** Restore viewport state (e.g. after script re-execution preserves scroll position). */
  setViewportState(offset: number, visibleBars: number): void {
    this.clearTradeMarkerHover();
    this.viewportOffset = offset;
    this.visibleBarCount = visibleBars;
    this.scheduleRedraw();
  }

  /** Get cached layout (for external viewport calculations). */
  getCachedLayout() {
    return this.cachedLayout;
  }

  /** Register a callback to fetch historical candles when panning left. */
  setFetchHistoryCallback(cb: (beforeTs: number, count: number, firstOpenPrice?: number) => Promise<Candle[] | null>): void {
    this.onFetchHistory = cb;
  }

  /** Subscribe to viewport scroll-end events. Returns unsubscribe function. */
  onScrollEnd(listener: (event: ViewportScrollEndEvent) => void): () => void {
    this.scrollEndListeners.push(listener);
    return () => {
      const idx = this.scrollEndListeners.indexOf(listener);
      if (idx >= 0) this.scrollEndListeners.splice(idx, 1);
    };
  }

  /**
   * Prepend historical candles; shift viewport to keep current view stable.
   * Call this after a fetchHistory callback resolves.
   */
  prependBars(newBars: Candle[]): void {
    const count = newBars.length;
    if (count === 0) return;

    // Prepend candles
    this.candles = [...newBars, ...this.candles];

    // Shift all plot series arrays by prepending NaN placeholders
    for (const [, values] of this.plotSeries) {
      const pad = new Array<number>(count).fill(NaN);
      values.unshift(...pad);
    }

    // Shift trade bar indices
    for (const trade of this.trades) {
      trade.barIndex += count;
    }

    // Keep same physical bars in view
    this.viewportOffset += count;
    this.clearTradeMarkerHover();

    this.scheduleRedraw();
  }

  // ── Pane Layout Computation ─────────────────────────────────────────

  private computePaneLayout(): { main: PaneRect; oscillator?: PaneRect } {
    const chartLeft = MARGIN.left;
    const chartRight = this.width - MARGIN.right;
    const chartTop = MARGIN.top;
    const chartBottom = this.height - MARGIN.bottom;
    const totalH = chartBottom - chartTop;

    const mainBottom = this.hasOscillators
      ? chartTop + totalH * this.mainPaneRatio
      : chartBottom;

    const main: PaneRect = {
      left: chartLeft, right: chartRight,
      top: chartTop, bottom: mainBottom,
      width: chartRight - chartLeft,
      height: mainBottom - chartTop,
    };

    if (this.hasOscillators) {
      const oscTop = mainBottom + PANE_GAP;
      const oscillator: PaneRect = {
        left: chartLeft, right: chartRight,
        top: oscTop, bottom: chartBottom,
        width: chartRight - chartLeft,
        height: chartBottom - oscTop,
      };
      return { main, oscillator };
    }

    return { main };
  }

  // ── Main Draw ───────────────────────────────────────────────────────

  private draw(): void {
    if (this.width === 0 || this.height === 0) return;
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    // 1. Background
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    if (this.candles.length === 0) {
      this.drawEmpty();
      return;
    }

    const layout = this.computePaneLayout();
    const bars = this.candles;

    // ── Viewport: compute visible window ──────────────────────────────────
    // visibleBarCount=0 means "default" — show DEFAULT_VISIBLE_BARS (or all if fewer).
    // Once set by user wheel, visibleBarCount is only changed by further wheel actions.
    // displayStart can go negative (blank area on left) when panning past the oldest data.
    // candleStep is always based on windowSize so bar width stays constant during panning.
    let windowSize: number;
    if (this.visibleBarCount > 0) {
      windowSize = this.visibleBarCount;
    } else {
      windowSize = Math.min(bars.length, DEFAULT_VISIBLE_BARS);
    }
    const rightEdge = Math.min(bars.length, bars.length - this.viewportOffset);
    const displayStart = rightEdge - windowSize;
    const displayEnd = rightEdge;
    // Actual data range to iterate (clamped to valid indices)
    const dataStart = Math.max(0, displayStart);
    const dataEnd = Math.min(bars.length, displayEnd);

    const candleStep = layout.main.width / windowSize;
    const candleWidth = Math.max(1, candleStep * 0.7);
    const indexToX = (i: number) => layout.main.left + (i - displayStart) * candleStep + candleStep / 2;

    // Cache layout for hit-testing
    this.cachedLayout = {
      displayStart, displayEnd, candleStep,
      chartLeft: layout.main.left, chartRight: layout.main.right,
      chartTop: layout.main.top, mainBottom: layout.main.bottom,
    };

    // Check if any overlay plot uses histogram, area, or areabr style (needs zero-line visible)
    const overlayNeedsZero = [...this.overlayPlotStyles.values()].some(s => s === 'histogram' || s === 'area' || s === 'areabr');
    // Filter labels by pane for range computation
    const mainLabels = this.labels.filter(l => !l.pane || l.pane === 'main');
    // 2. Compute price ranges (visible window only)
    const mainRange = this.computeVisibleRange(
      dataStart, dataEnd, this.overlayPlots, this.overlayHlines, true, overlayNeedsZero, mainLabels,
    );
    if (this.trades.some(t => t.kind === 'entry_filled' || t.kind === 'exit_filled')) {
      // Reserve bottom space for two stacked trade markers so the lowest
      // candles never reach the marker strip.
      const reservedPx = MARKER_ARROW.height * 2 + 3 + 8 + 4;
      const span = mainRange.max - mainRange.min;
      const delta = (reservedPx * span) / Math.max(1, layout.main.height - reservedPx);
      mainRange.min -= delta;
    }
    // Check if any oscillator plot uses histogram, area, or areabr style (needs zero-line visible)
    const oscNeedsZero = [...this.oscillatorPlotStyles.values()].some(s => s === 'histogram' || s === 'area' || s === 'areabr');
    const oscLabels = this.labels.filter(l => l.pane === 'oscillator');

    const oscRange = this.hasOscillators
      ? this.computeVisibleRange(dataStart, dataEnd, this.oscillatorPlots, this.oscillatorHlines, false, oscNeedsZero, oscLabels)
      : null;

    // 3. Draw main pane
    this.drawMainPane(ctx, layout.main, mainRange, dataStart, dataEnd, indexToX, candleWidth, candleStep);
    if (this.tradeFocus) {
      this.tradeFocus.forEach((focus, focusIndex) => {
        const index = bars.findIndex(candle => candle.time === focus.time);
        if (index < dataStart || index >= dataEnd) return;
        const x = indexToX(index);
        ctx.save();
        ctx.strokeStyle = '#e9bc68';
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x, layout.main.top);
        ctx.lineTo(x, layout.main.bottom);
        ctx.stroke();
        ctx.fillStyle = '#e9bc68';
        ctx.font = '12px sans-serif';
        ctx.textAlign = x > layout.main.right - 64 ? 'right' : 'left';
        ctx.fillText(focus.label, x + (ctx.textAlign === 'right' ? -4 : 4), layout.main.top + 30 + focusIndex * 14);
        ctx.restore();
      });
    }

    // 4. Draw oscillator pane if present
    if (layout.oscillator && oscRange) {
      this.drawPaneDivider(ctx, layout.oscillator.top - PANE_GAP / 2, layout.main.left, layout.main.right,
        this.isDividerHovered || this.isDraggingDivider);
      this.drawOscillatorPane(ctx, layout.oscillator, oscRange, dataStart, dataEnd, indexToX, candleWidth, candleStep);
    }

    // 4.5. Draw chart labels (chart.label.new())
    this.drawLabels(ctx, layout.main, mainRange, dataStart, dataEnd, indexToX, 'main');
    if (layout.oscillator && oscRange) {
      this.drawLabels(ctx, layout.oscillator, oscRange, dataStart, dataEnd, indexToX, 'oscillator');
    }

    // 5. Script name badge
    if (this.metadata) {
      const badge = `${this.metadata.name}  [${this.metadata.mode}]`;
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(badge, layout.main.right - 4, layout.main.top + 14);
    }

    // 6. "Go to live" button when panned away from right edge
    if (this.viewportOffset > 0 && !this.isPanning) {
      this.drawGoLiveButton(ctx, layout.main);
    }

    // 7. Loading history indicator
    if (this.isLoadingHistory) {
      ctx.fillStyle = 'rgba(22, 27, 34, 0.85)';
      ctx.fillRect(layout.main.left + 8, layout.main.top + 8, 130, 22);
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('Loading history...', layout.main.left + 14, layout.main.top + 23);
    }

    // 8. Draw shared X-axis time labels LAST so they're never covered by pane content
    // Labels go in the bottom margin of the entire chart area
    const xAxisY = this.height - MARGIN.bottom / 2 + 4;
    this.drawTimeLabels(ctx, xAxisY, displayStart, displayEnd, indexToX, candleStep, bars.length);

    // 9. Draw crosshair and OHLC header on hover
    if (this.isMouseOver && this.hoveredCandleIndex >= 0) {
      this.drawCrosshairAndOHLCHeader(ctx, layout, indexToX);
    }
  }

  // ── Range Computation (viewport-aware) ────────────────────────────────

  private computeVisibleRange(
    displayStart: number,
    displayEnd: number,
    plots: Map<string, number[]>,
    hlines: { price: number }[],
    includeOHLC: boolean = true,
    includeZero: boolean = false,
    labels: LabelData[] = [],
  ): { min: number; max: number } {
    let min = Infinity, max = -Infinity;

    // OHLC candles in visible window (main pane only)
    if (includeOHLC) {
      for (let i = displayStart; i < displayEnd; i++) {
        const c = this.candles[i];
        min = Math.min(min, c.low);
        max = Math.max(max, c.high);
      }
    }

    // Plot series in visible window
    for (const values of plots.values()) {
      for (let i = displayStart; i < Math.min(displayEnd, values.length); i++) {
        const v = values[i];
        if (!isNaN(v)) {
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
      }
    }

    for (const hl of hlines) {
      min = Math.min(min, hl.price);
      max = Math.max(max, hl.price);
    }

    // Include labels in visible range
    for (const label of labels) {
      if (label.x >= displayStart && label.x < displayEnd) {
        min = Math.min(min, label.y);
        max = Math.max(max, label.y);
      }
    }

    // Ensure zero is visible (needed for histogram bars to render from baseline)
    if (includeZero) {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }

    if (min === Infinity) { min = 0; max = 1; }
    if (min === max) { min -= 1; max += 1; }

    const padding = (max - min) * 0.05;
    return { min: min - padding, max: max + padding };
  }

  // ── Main Pane Drawing ───────────────────────────────────────────────

  /**
   * Draw per-bar background colors (chart.bgcolor()).
   * Renders vertical strips spanning the full pane height for each bar
   * where a bgcolor is defined.
   */
  private drawBgColors(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    bgColors: BgColorData[],
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    candleStep: number,
  ): void {
    if (bgColors.length === 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.width, rect.height);
    ctx.clip();
    for (const bg of bgColors) {
      for (let i = displayStart; i < displayEnd; i++) {
        const color = bg.colors[i];
        if (!color) continue;
        const x = indexToX(i);
        ctx.fillStyle = color;
        ctx.fillRect(x - candleStep / 2, rect.top, candleStep, rect.height);
      }
    }
    ctx.restore();
  }

  private drawMainPane(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    range: { min: number; max: number },
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    candleWidth: number,
    candleStep: number,
  ): void {
    const priceToY = (price: number) => rect.top + (1 - (price - range.min) / (range.max - range.min)) * rect.height;

    // Grid + Y-axis labels
    this.drawPaneGrid(ctx, rect, range.min, range.max, priceToY);

    // Background colors (behind everything)
    this.drawBgColors(ctx, rect, this.bgColors.filter(b => !b.pane || b.pane === 'main'), displayStart, displayEnd, indexToX, candleStep);

    // ── Batched Candlestick Rendering ──────────────────────────────────────
    // Group by color to minimize GPU state changes (1 draw call per color group
    // instead of 1 per candle). This reduces ~900 draw calls to ~4 for 300 candles.

    // 1. Batch ALL up-wicks into one path
    ctx.strokeStyle = COLORS.upCandle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = displayStart; i < displayEnd; i++) {
      const c = this.candles[i];
      if (c.close < c.open) continue; // skip down candles
      const x = indexToX(i);
      ctx.moveTo(x, priceToY(c.high));
      ctx.lineTo(x, priceToY(c.low));
    }
    ctx.stroke();

    // 2. Batch ALL down-wicks into one path
    ctx.strokeStyle = COLORS.downCandle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = displayStart; i < displayEnd; i++) {
      const c = this.candles[i];
      if (c.close >= c.open) continue; // skip up candles
      const x = indexToX(i);
      ctx.moveTo(x, priceToY(c.high));
      ctx.lineTo(x, priceToY(c.low));
    }
    ctx.stroke();

    // 3. Batch ALL up-bodies (same fillStyle = zero state changes)
    ctx.fillStyle = COLORS.upCandle;
    for (let i = displayStart; i < displayEnd; i++) {
      const c = this.candles[i];
      if (c.close < c.open) continue;
      const x = indexToX(i);
      const bodyTop = priceToY(Math.max(c.open, c.close));
      const bodyBottom = priceToY(Math.min(c.open, c.close));
      const bodyH = Math.max(1, bodyBottom - bodyTop);
      ctx.fillRect(x - candleWidth / 2, bodyTop, candleWidth, bodyH);
    }

    // 4. Batch ALL down-bodies
    ctx.fillStyle = COLORS.downCandle;
    for (let i = displayStart; i < displayEnd; i++) {
      const c = this.candles[i];
      if (c.close >= c.open) continue;
      const x = indexToX(i);
      const bodyTop = priceToY(Math.max(c.open, c.close));
      const bodyBottom = priceToY(Math.min(c.open, c.close));
      const bodyH = Math.max(1, bodyBottom - bodyTop);
      ctx.fillRect(x - candleWidth / 2, bodyTop, candleWidth, bodyH);
    }

    // Overlay fills (behind plot lines)
    this.drawFills(ctx, rect, this.overlayFills, this.overlayPlots, displayStart, displayEnd, indexToX, priceToY);

    // Overlay plot lines
    this.drawPlotLines(ctx, rect, this.overlayPlots, this.overlayPlotColors, this.overlayPlotPerBarColors, this.overlayPlotStyles, displayStart, displayEnd, indexToX, candleWidth, priceToY);

    // Overlay hlines
    this.drawHlines(ctx, rect, this.overlayHlines, priceToY);

    // Trade markers (only visible ones)
    this.drawTradeMarkers(ctx, indexToX, rect, displayStart, displayEnd);

    // Legend — show value at hovered bar if available, otherwise last bar
    this.drawLegend(ctx, this.overlayPlots, this.overlayPlotColors, this.overlayPlotStyles, rect.left + 8, rect.top + 8, this.hoveredCandleIndex >= 0 ? this.hoveredCandleIndex : -1);
  }

  // ── Oscillator Pane Drawing ─────────────────────────────────────────

  private drawOscillatorPane(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    range: { min: number; max: number },
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    candleWidth: number,
    candleStep: number,
  ): void {
    const priceToY = (price: number) => rect.top + (1 - (price - range.min) / (range.max - range.min)) * rect.height;

    // Grid + Y-axis labels
    this.drawPaneGrid(ctx, rect, range.min, range.max, priceToY);

    // Background colors (behind everything)
    this.drawBgColors(ctx, rect, this.bgColors.filter(b => b.pane === 'oscillator'), displayStart, displayEnd, indexToX, candleStep);

    // Oscillator fills (behind plot lines)
    this.drawFills(ctx, rect, this.oscillatorFills, this.oscillatorPlots, displayStart, displayEnd, indexToX, priceToY);

    // Oscillator plot lines
    this.drawPlotLines(ctx, rect, this.oscillatorPlots, this.oscillatorPlotColors, this.oscillatorPlotPerBarColors, this.oscillatorPlotStyles, displayStart, displayEnd, indexToX, candleWidth, priceToY);

    // Oscillator hlines
    this.drawHlines(ctx, rect, this.oscillatorHlines, priceToY);

    // Legend — show value at hovered bar if available, otherwise last bar
    this.drawLegend(ctx, this.oscillatorPlots, this.oscillatorPlotColors, this.oscillatorPlotStyles, rect.left + 8, rect.top + 8, this.hoveredCandleIndex >= 0 ? this.hoveredCandleIndex : -1);
  }

  // ── Label Drawing ──────────────────────────────────────────────────────

  /**
   * Draw text labels created via chart.label.new().
   * Labels are positioned by bar index (x) and price (y).
   * Style determines the label appearance (triangle direction, text position).
   */
  private drawLabels(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    range: { min: number; max: number },
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    pane: 'main' | 'oscillator',
  ): void {
    const priceToY = (price: number) => rect.top + (1 - (price - range.min) / (range.max - range.min)) * rect.height;

    // Filter labels for this pane
    const paneLabels = this.labels.filter(l => {
      const labelPane = l.pane || 'main';
      return labelPane === pane;
    });

    if (paneLabels.length === 0) return;

    ctx.save();
    // Clip to pane rect to prevent overflow
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.width, rect.height);
    ctx.clip();

    for (const label of paneLabels) {
      const x = indexToX(label.x);
      const y = priceToY(label.y);

      // Skip if outside visible area
      if (x < rect.left - 50 || x > rect.right + 50) continue;
      if (y < rect.top - 50 || y > rect.bottom + 50) continue;

      const color = label.color || '#c9d1d9';
      const style = label.style || 'label_up';
      const text = label.text;

      // Measure text
      ctx.font = '10px "JetBrains Mono", monospace';
      const metrics = ctx.measureText(text);
      const textWidth = metrics.width;
      const textHeight = 12;
      const padding = 4;
      const boxWidth = textWidth + padding * 2;
      const boxHeight = textHeight + padding * 2;

      // Draw based on style
      if (style === 'label_up') {
        // Triangle pointing up, text above
        this.drawLabelTriangle(ctx, x, y, boxWidth, boxHeight, text, color, 'up');
      } else if (style === 'label_down') {
        // Triangle pointing down, text below
        this.drawLabelTriangle(ctx, x, y, boxWidth, boxHeight, text, color, 'down');
      } else if (style === 'label_left') {
        // Text to the left
        this.drawLabelBox(ctx, x - boxWidth - 8, y - boxHeight / 2, boxWidth, boxHeight, text, color);
      } else if (style === 'label_right') {
        // Text to the right
        this.drawLabelBox(ctx, x + 8, y - boxHeight / 2, boxWidth, boxHeight, text, color);
      } else if (style === 'label_center') {
        // Text centered on point
        this.drawLabelBox(ctx, x - boxWidth / 2, y - boxHeight / 2, boxWidth, boxHeight, text, color);
      } else if (style === 'label_flag') {
        // Flag style: small circle with text
        this.drawLabelFlag(ctx, x, y, boxWidth, boxHeight, text, color);
      } else if (style === 'label_arrow_up') {
        // Arrow pointing up
        this.drawLabelArrow(ctx, x, y, boxWidth, boxHeight, text, color, 'up');
      } else if (style === 'label_arrow_down') {
        // Arrow pointing down
        this.drawLabelArrow(ctx, x, y, boxWidth, boxHeight, text, color, 'down');
      } else {
        // Default: simple box
        this.drawLabelBox(ctx, x - boxWidth / 2, y - boxHeight / 2, boxWidth, boxHeight, text, color);
      }
    }

    ctx.restore();
  }

  /** Draw a label with triangle pointer (up or down) */
  private drawLabelTriangle(
    ctx: CanvasRenderingContext2D,
    x: number, y: number,
    boxWidth: number, boxHeight: number,
    text: string, color: string,
    direction: 'up' | 'down',
  ): void {
    const triangleSize = 6;
    const cornerRadius = 3;

    // Solid color background
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;

    if (direction === 'up') {
      // Box above, triangle pointing down to y
      const boxX = x - boxWidth / 2;
      const boxY = y - boxHeight - triangleSize;

      // Draw rounded box
      this.drawRoundedRect(ctx, boxX, boxY, boxWidth, boxHeight, cornerRadius);
      ctx.fill();
      ctx.stroke();

      // Draw triangle
      ctx.beginPath();
      ctx.moveTo(x - triangleSize, boxY + boxHeight);
      ctx.lineTo(x, y);
      ctx.lineTo(x + triangleSize, boxY + boxHeight);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Draw text
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, boxY + boxHeight / 2);
    } else {
      // Box below, triangle pointing up to y
      const boxX = x - boxWidth / 2;
      const boxY = y + triangleSize;

      // Draw triangle
      ctx.beginPath();
      ctx.moveTo(x - triangleSize, boxY);
      ctx.lineTo(x, y);
      ctx.lineTo(x + triangleSize, boxY);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Draw rounded box
      this.drawRoundedRect(ctx, boxX, boxY, boxWidth, boxHeight, cornerRadius);
      ctx.fill();
      ctx.stroke();

      // Draw text
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, boxY + boxHeight / 2);
    }
  }

  /** Draw a simple label box */
  private drawLabelBox(
    ctx: CanvasRenderingContext2D,
    x: number, y: number,
    boxWidth: number, boxHeight: number,
    text: string, color: string,
  ): void {
    const cornerRadius = 3;

    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;

    this.drawRoundedRect(ctx, x, y, boxWidth, boxHeight, cornerRadius);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + boxWidth / 2, y + boxHeight / 2);
  }

  /** Draw a flag-style label (circle with text) */
  private drawLabelFlag(
    ctx: CanvasRenderingContext2D,
    x: number, y: number,
    boxWidth: number, boxHeight: number,
    text: string, color: string,
  ): void {
    // Draw circle marker
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();

    // Draw text box to the right
    const boxX = x + 6;
    const boxY = y - boxHeight / 2;
    this.drawLabelBox(ctx, boxX, boxY, boxWidth, boxHeight, text, color);
  }

  /** Draw an arrow-style label */
  private drawLabelArrow(
    ctx: CanvasRenderingContext2D,
    x: number, y: number,
    boxWidth: number, boxHeight: number,
    text: string, color: string,
    direction: 'up' | 'down',
  ): void {
    const arrowSize = 8;

    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;

    if (direction === 'up') {
      // Arrow pointing up from y
      ctx.beginPath();
      ctx.moveTo(x, y - arrowSize);
      ctx.lineTo(x - arrowSize / 2, y);
      ctx.lineTo(x + arrowSize / 2, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Text above arrow
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(text, x, y - arrowSize - 2);
    } else {
      // Arrow pointing down from y
      ctx.beginPath();
      ctx.moveTo(x, y + arrowSize);
      ctx.lineTo(x - arrowSize / 2, y);
      ctx.lineTo(x + arrowSize / 2, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Text below arrow
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(text, x, y + arrowSize + 2);
    }
  }

  /** Helper to draw a rounded rectangle */
  private drawRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number, y: number,
    width: number, height: number,
    radius: number,
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  // ── Reusable Drawing Methods ────────────────────────────────────────

  private drawPaneGrid(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    pMin: number, pMax: number,
    priceToY: (p: number) => number,
  ): void {
    const lines = 4;
    const step = (pMax - pMin) / lines;

    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 0.5;
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';

    for (let i = 0; i <= lines; i++) {
      const price = pMin + i * step;
      const y = priceToY(price);

      if (y >= rect.top && y <= rect.bottom) {
        ctx.beginPath();
        ctx.moveTo(rect.left, y);
        ctx.lineTo(rect.right, y);
        ctx.stroke();

        // Keep the label's text box inside its own pane. The main pane's bottom
        // label and the oscillator pane's top label are only PANE_GAP apart and
        // would otherwise print on top of each other.
        const labelY = Math.min(Math.max(y + 3, rect.top + 9), rect.bottom - 1);
        ctx.fillText(fmtPrice(price), rect.left - 6, labelY);
      }
    }
  }

  private drawFills(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    fills: FillData[],
    plots: Map<string, number[]>,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    for (const fill of fills) {
      const series1 = plots.get(fill.plot1Id);
      const series2 = plots.get(fill.plot2Id);
      if (!series1 || !series2) continue;

      ctx.fillStyle = fill.color;
      ctx.beginPath();

      // Forward path along series1 (top edge)
      let started = false;
      const end = Math.min(displayEnd, series1.length, series2.length);
      for (let i = displayStart; i < end; i++) {
        const v1 = series1[i];
        if (isNaN(v1)) continue;
        const x = indexToX(i);
        const y = priceToY(v1);
        if (y < rect.top || y > rect.bottom) continue;
        if (!started) { ctx.moveTo(x, y); started = true; }
        else ctx.lineTo(x, y);
      }

      // Reverse path along series2 (bottom edge)
      for (let i = end - 1; i >= displayStart; i--) {
        const v2 = series2[i];
        if (isNaN(v2)) continue;
        const x = indexToX(i);
        const y = priceToY(v2);
        if (y < rect.top || y > rect.bottom) continue;
        ctx.lineTo(x, y);
      }

      ctx.closePath();
      ctx.fill();
    }
  }

  private drawPlotLines(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    plots: Map<string, number[]>,
    plotColors: Map<string, string>,
    plotPerBarColors: Map<string, (string | undefined)[]>,
    plotStyles: Map<string, string>,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    candleWidth: number,
    priceToY: (v: number) => number,
  ): void {
    let colorIdx = 0;
    for (const [title, values] of plots) {
      const defaultColor = plotColors.get(title) || PLOT_COLORS[colorIdx % PLOT_COLORS.length];
      const style = plotStyles.get(title);
      const perBarColors = plotPerBarColors.get(title);
      colorIdx++;

      // Dispatch to style-specific renderer
      if (style === 'histogram') {
        this.drawHistogram(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, candleWidth, priceToY);
        continue;
      }
      if (style === 'area') {
        this.drawArea(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'stepline') {
        this.drawStepLine(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'cross') {
        this.drawCross(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'circles') {
        this.drawCircles(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'line_with_markers') {
        this.drawLineWithMarkers(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'columns') {
        this.drawColumns(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, candleWidth, priceToY);
        continue;
      }
      if (style === 'stepline_diamond') {
        this.drawStepLineDiamond(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'stepline_square') {
        this.drawStepLineSquare(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'stepline_round') {
        this.drawStepLineRound(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'areabr') {
        this.drawAreaBreak(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }
      if (style === 'candle') {
        this.drawCandle(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, candleWidth, priceToY);
        continue;
      }
      if (style === 'linebr') {
        this.drawLineBreak(ctx, rect, values, defaultColor, displayStart, displayEnd, indexToX, priceToY);
        continue;
      }

      // Default line style — supports per-bar color changes
      ctx.lineWidth = 1.5;

      const end = Math.min(displayEnd, values.length);
      let prevX = 0, prevY = 0;
      let prevColor = '';
      let hasPrev = false;

      for (let i = displayStart; i < end; i++) {
        const v = values[i];
        if (isNaN(v)) {
          hasPrev = false;
          continue;
        }
        const x = indexToX(i);
        const y = priceToY(v);

        // Clip to pane rect
        if (y < rect.top || y > rect.bottom) {
          hasPrev = false;
          continue;
        }

        // Get per-bar color (fall back to default)
        const barColor = (perBarColors && perBarColors[i]) || defaultColor;

        if (hasPrev) {
          // Draw segment from previous point to current point
          // Use the current bar's color for this segment
          if (barColor !== prevColor) {
            // Color changed — stroke the previous segment if any, then start new path
            // We draw each segment individually when colors change
          }
          ctx.strokeStyle = barColor;
          ctx.beginPath();
          ctx.moveTo(prevX, prevY);
          ctx.lineTo(x, y);
          ctx.stroke();
        }

        prevX = x;
        prevY = y;
        prevColor = barColor;
        hasPrev = true;
      }
    }
  }

  /**
   * Render a histogram series as vertical bars from the zero-line to each value.
   * Matches TradingView/Pine Script plot.style_histogram behavior.
   */
  private drawHistogram(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    barWidth: number,
    priceToY: (v: number) => number,
  ): void {
    const zeroY = priceToY(0);
    // Clamp zero-line to pane bounds so bars still draw when 0 is outside view
    const clampedZeroY = Math.max(rect.top, Math.min(rect.bottom, zeroY));

    ctx.fillStyle = color;
    const end = Math.min(displayEnd, values.length);
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;

      const x = indexToX(i);
      const valY = priceToY(v);
      // Clip to pane rect
      const clampedValY = Math.max(rect.top, Math.min(rect.bottom, valY));

      const top = Math.min(clampedZeroY, clampedValY);
      const bottom = Math.max(clampedZeroY, clampedValY);
      const h = Math.max(1, bottom - top);
      ctx.fillRect(x - barWidth / 2, top, barWidth, h);
    }
  }

  /**
   * Render an area chart: filled region between the line and the zero-line,
   * with a solid line on top. Matches Pine Script plot.style_area.
   */
  private drawArea(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    const zeroY = Math.max(rect.top, Math.min(rect.bottom, priceToY(0)));
    const end = Math.min(displayEnd, values.length);

    // Collect contiguous segments (break at NaN)
    const segments: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] = [];
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) {
        if (current.length > 0) { segments.push(current); current = []; }
        continue;
      }
      const x = indexToX(i);
      const y = Math.max(rect.top, Math.min(rect.bottom, priceToY(v)));
      current.push({ x, y });
    }
    if (current.length > 0) segments.push(current);

    // Draw filled area for each segment
    ctx.save();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = color;
    for (const seg of segments) {
      if (seg.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(seg[0].x, zeroY);
      for (const pt of seg) ctx.lineTo(pt.x, pt.y);
      ctx.lineTo(seg[seg.length - 1].x, zeroY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Draw solid line on top
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    for (const seg of segments) {
      if (seg.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(seg[0].x, seg[0].y);
      for (let j = 1; j < seg.length; j++) ctx.lineTo(seg[j].x, seg[j].y);
      ctx.stroke();
    }
  }

  /**
   * Render a step-line (staircase) chart. Each segment goes horizontal then vertical.
   * Matches Pine Script plot.style_stepline.
   */
  private drawStepLine(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    let prevY = 0;

    const end = Math.min(displayEnd, values.length);
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) { started = false; continue; }
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) { started = false; continue; }

      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        // Horizontal to new x at old y, then vertical to new y
        ctx.lineTo(x, prevY);
        ctx.lineTo(x, y);
      }
      prevY = y;
    }
    ctx.stroke();
  }

  /**
   * Render X-shaped markers at each data point.
   * Matches Pine Script plot.style_cross.
   */
  private drawCross(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    const size = 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    const end = Math.min(displayEnd, values.length);
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) continue;
      ctx.beginPath();
      ctx.moveTo(x - size, y - size);
      ctx.lineTo(x + size, y + size);
      ctx.moveTo(x + size, y - size);
      ctx.lineTo(x - size, y + size);
      ctx.stroke();
    }
  }

  /**
   * Render hollow circle outlines at each data point.
   * Matches Pine Script plot.style_circles.
   */
  private drawCircles(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    const radius = 3;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    const end = Math.min(displayEnd, values.length);
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) continue;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /**
   * Render a solid line with filled circle markers at each data point.
   * Matches Pine Script plot.style_line_with_markers.
   */
  private drawLineWithMarkers(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    const markerRadius = 4;
    const end = Math.min(displayEnd, values.length);

    // Pass 1: draw the line
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) { started = false; continue; }
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) { started = false; continue; }
      if (!started) { ctx.moveTo(x, y); started = true; }
      else { ctx.lineTo(x, y); }
    }
    ctx.stroke();

    // Pass 2: draw filled markers on top
    ctx.fillStyle = color;
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) continue;
      ctx.beginPath();
      ctx.arc(x, y, markerRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /**
   * Render column bars from the bottom of the pane to each value.
   * Full-width bars with small gaps, unlike histogram which draws from zero-line.
   * Matches Pine Script plot.style_columns.
   */
  private drawColumns(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    barWidth: number,
    priceToY: (v: number) => number,
  ): void {
    ctx.fillStyle = color;
    const end = Math.min(displayEnd, values.length);
    const colWidth = Math.max(1, barWidth - 1); // 1px gap between columns
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;
      const x = indexToX(i);
      const valY = priceToY(v);
      const clampedValY = Math.max(rect.top, Math.min(rect.bottom, valY));
      const top = Math.min(rect.bottom, clampedValY);
      const bottom = rect.bottom;
      const h = Math.max(1, bottom - top);
      ctx.fillRect(x - colWidth / 2, top, colWidth, h);
    }
  }

  /**
   * Draw step-line markers with a specific marker shape at each data point.
   * Shared helper for the 3 stepline variants.
   */
  private drawStepLineWithMarkers(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
    markerShape: 'diamond' | 'square' | 'round',
  ): void {
    // Draw the step line first
    this.drawStepLine(ctx, rect, values, color, displayStart, displayEnd, indexToX, priceToY);

    // Overlay markers at each data point
    const end = Math.min(displayEnd, values.length);
    ctx.fillStyle = color;
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) continue;

      if (markerShape === 'diamond') {
        const s = 4;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-s / 2, -s / 2, s, s);
        ctx.restore();
      } else if (markerShape === 'square') {
        ctx.fillRect(x - 3, y - 3, 6, 6);
      } else {
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawStepLineDiamond(
    ctx: CanvasRenderingContext2D, rect: PaneRect, values: number[], color: string,
    displayStart: number, displayEnd: number, indexToX: (i: number) => number, priceToY: (v: number) => number,
  ): void {
    this.drawStepLineWithMarkers(ctx, rect, values, color, displayStart, displayEnd, indexToX, priceToY, 'diamond');
  }

  private drawStepLineSquare(
    ctx: CanvasRenderingContext2D, rect: PaneRect, values: number[], color: string,
    displayStart: number, displayEnd: number, indexToX: (i: number) => number, priceToY: (v: number) => number,
  ): void {
    this.drawStepLineWithMarkers(ctx, rect, values, color, displayStart, displayEnd, indexToX, priceToY, 'square');
  }

  private drawStepLineRound(
    ctx: CanvasRenderingContext2D, rect: PaneRect, values: number[], color: string,
    displayStart: number, displayEnd: number, indexToX: (i: number) => number, priceToY: (v: number) => number,
  ): void {
    this.drawStepLineWithMarkers(ctx, rect, values, color, displayStart, displayEnd, indexToX, priceToY, 'round');
  }

  /**
   * Render an area chart with break — fills above zero with the plot color,
   * fills below zero with a contrasting red tone.
   * Matches Pine Script plot.style_areabr.
   */
  private drawAreaBreak(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    const zeroY = Math.max(rect.top, Math.min(rect.bottom, priceToY(0)));
    const end = Math.min(displayEnd, values.length);
    const breakColor = '#E53935';

    // Collect contiguous segments (break at NaN)
    const segments: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] = [];
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) {
        if (current.length > 0) { segments.push(current); current = []; }
        continue;
      }
      const x = indexToX(i);
      const y = Math.max(rect.top, Math.min(rect.bottom, priceToY(v)));
      current.push({ x, y });
    }
    if (current.length > 0) segments.push(current);

    // Draw filled areas split by zero-line
    for (const seg of segments) {
      if (seg.length < 2) continue;

      // Above zero fill
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.left, rect.top, rect.right - rect.left, zeroY - rect.top);
      ctx.clip();
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(seg[0].x, zeroY);
      for (const pt of seg) ctx.lineTo(pt.x, pt.y);
      ctx.lineTo(seg[seg.length - 1].x, zeroY);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Below zero fill
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.left, zeroY, rect.right - rect.left, rect.bottom - zeroY);
      ctx.clip();
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = breakColor;
      ctx.beginPath();
      ctx.moveTo(seg[0].x, zeroY);
      for (const pt of seg) ctx.lineTo(pt.x, pt.y);
      ctx.lineTo(seg[seg.length - 1].x, zeroY);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Draw solid line on top
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    for (const seg of segments) {
      if (seg.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(seg[0].x, seg[0].y);
      for (let j = 1; j < seg.length; j++) ctx.lineTo(seg[j].x, seg[j].y);
      ctx.stroke();
    }
  }

  /**
   * Render mini candlestick markers at each data point.
   * Since plot() provides a single value, renders as a small filled body with wick lines.
   * Matches Pine Script plot.style_candle.
   */
  private drawCandle(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    candleWidth: number,
    priceToY: (v: number) => number,
  ): void {
    const bodyWidth = Math.max(2, candleWidth * 0.5);
    const bodyHalfHeight = 3; // px each side of center
    const wickExtend = 4;    // px above and below body

    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;

    const end = Math.min(displayEnd, values.length);
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) continue;
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) continue;

      const bodyTop = y - bodyHalfHeight;
      const bodyBottom = y + bodyHalfHeight;
      const wickTop = bodyTop - wickExtend;
      const wickBottom = bodyBottom + wickExtend;

      // Upper wick
      ctx.beginPath();
      ctx.moveTo(x, Math.max(rect.top, wickTop));
      ctx.lineTo(x, bodyTop);
      ctx.stroke();

      // Body
      ctx.fillRect(x - bodyWidth / 2, bodyTop, bodyWidth, bodyHalfHeight * 2);

      // Lower wick
      ctx.beginPath();
      ctx.moveTo(x, bodyBottom);
      ctx.lineTo(x, Math.min(rect.bottom, wickBottom));
      ctx.stroke();
    }
  }

  /**
   * Render a line that explicitly breaks at NaN gaps.
   * Functionally identical to the default line rendering, but having it as a
   * named style makes the intent clear and allows future differentiation.
   * Matches Pine Script plot.style_linebr.
   */
  private drawLineBreak(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    values: number[],
    color: string,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    priceToY: (v: number) => number,
  ): void {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;

    const end = Math.min(displayEnd, values.length);
    for (let i = displayStart; i < end; i++) {
      const v = values[i];
      if (isNaN(v)) { started = false; continue; }
      const x = indexToX(i);
      const y = priceToY(v);
      if (y < rect.top || y > rect.bottom) { started = false; continue; }
      if (!started) { ctx.moveTo(x, y); started = true; }
      else { ctx.lineTo(x, y); }
    }
    ctx.stroke();
  }

  private drawHlines(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
    hlines: { price: number; color?: string; title?: string }[],
    priceToY: (p: number) => number,
  ): void {
    for (const hl of hlines) {
      const y = priceToY(hl.price);
      if (y < rect.top || y > rect.bottom) continue;

      ctx.strokeStyle = hl.color || '#787b86';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(rect.left, y);
      ctx.lineTo(rect.right, y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Label
      if (hl.title) {
        ctx.fillStyle = hl.color || '#787b86';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(hl.title, rect.left + 4, y - 4);
      }
    }
  }

  private drawTimeLabels(
    ctx: CanvasRenderingContext2D,
    y: number,
    displayStart: number,
    displayEnd: number,
    indexToX: (i: number) => number,
    candleStep: number,
    barCount: number,
  ): void {
    if (barCount === 0 || candleStep <= 0) return;

    ctx.save();
    // Clip to the bottom margin area so labels never bleed into panes
    const clipTop = y - 12;
    ctx.beginPath();
    ctx.rect(0, clipTop, this.width, this.height - clipTop);
    ctx.clip();

    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';

    const chartLeft = MARGIN.left;
    const chartRight = this.width - MARGIN.right;

    // Space labels ~100px apart
    const labelEvery = Math.max(1, Math.round(100 / candleStep));

    // Determine label format based on visible time range
    const start = Math.max(0, displayStart);
    const end = Math.min(barCount, displayEnd);
    const format = this.pickLabelFormat(start, end);

    // Iterate over valid bar indices, position each label at the EXACT same
    // x-coordinate as its candle (indexToX). This guarantees labels and
    // candles scroll together — they share the same pixel transform.
    for (let i = start; i < end; i += labelEvery) {
      const x = indexToX(i);
      if (x < chartLeft - candleStep || x > chartRight + candleStep) continue;

      const candle = this.candles[i];
      const label = this.formatLabel(new Date(candle.time * 1000), format);
      ctx.fillText(label, x, y);
    }

    ctx.restore();
  }

  // ── Adaptive Label Format ──────────────────────────────────────────────

  private pickLabelFormat(start: number, end: number): 'time' | 'dayTime' | 'date' | 'monthYear' {
    if (start >= end || start >= this.candles.length) return 'date';
    const first = this.candles[start].time;
    const last = this.candles[Math.min(end, this.candles.length) - 1].time;
    const spanSec = last - first;
    const spanHours = spanSec / 3600;

    if (spanHours < 24) return 'time';          // < 1 day → HH:MM
    if (spanHours < 24 * 7) return 'dayTime';   // 1–7 days → Day HH:MM
    if (spanHours < 24 * 90) return 'date';     // 7–90 days → Mon DD
    return 'monthYear';                          // > 90 days → Mon YYYY
  }

  private formatLabel(d: Date, fmt: 'time' | 'dayTime' | 'date' | 'monthYear'): string {
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');

    switch (fmt) {
      case 'time':
        return `${hh}:${mm}`;
      case 'dayTime':
        return `${DAYS[d.getUTCDay()]} ${hh}:${mm}`;
      case 'date':
        return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
      case 'monthYear':
        return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    }
  }

  private clearTradeMarkerHover(): void {
    this.hoveredTradeKey = null;
    if (this.tradeTooltipLayer) this.tradeTooltipLayer.style.display = 'none';
  }

  private ensureTradeTooltipLayer(): HTMLDivElement {
    if (!this.tradeTooltipLayer) {
      const layer = document.createElement('div');
      layer.className = 'qs-trade-tooltips';
      layer.style.display = 'none';
      this.container.appendChild(layer);
      this.tradeTooltipLayer = layer;
    }
    return this.tradeTooltipLayer;
  }

  private tradeEventTime(event: TradeEvent): number | null {
    if (event.time > 0) return event.time;
    const bar = this.candles[event.barIndex];
    return bar ? bar.time : null;
  }

  private populateTradeTooltip(card: HTMLDivElement, marker: TradeMarkerRender): void {
    const event = marker.event;
    const isEntry = marker.role === 'entry';
    const entry = isEntry
      ? event
      : this.trades.find(e => e.kind === 'entry_filled' && e.tradeId === event.tradeId);
    const exits = this.trades.filter(e => e.kind === 'exit_filled' && e.tradeId === event.tradeId);

    const header = document.createElement('div');
    header.className = 'qs-trade-tooltip-header';
    const dot = document.createElement('span');
    dot.className = 'qs-trade-tooltip-dot';
    dot.style.background = marker.color;
    const title = document.createElement('span');
    title.textContent = `${marker.long ? 'Long' : 'Short'} ${isEntry ? 'entry' : 'exit'}`;
    header.append(dot, title);
    card.append(header);

    const addRow = (label: string, value: string, toneClass?: string) => {
      const row = document.createElement('div');
      row.className = 'qs-trade-tooltip-row';
      const labelEl = document.createElement('span');
      labelEl.className = 'qs-trade-tooltip-label';
      labelEl.textContent = label;
      const valueEl = document.createElement('span');
      valueEl.className = 'qs-trade-tooltip-value' + (toneClass ? ` ${toneClass}` : '');
      valueEl.textContent = value;
      row.append(labelEl, valueEl);
      card.append(row);
    };

    if (event.tradeId) addRow('Order', `#${event.tradeId}`);

    if (entry) {
      addRow('Entry', `${fmtPrice(entry.price)} × ${fmtQty(entry.qty)}`);
      const time = this.tradeEventTime(entry);
      if (time !== null) addRow('Entry time', utcDateTime.format(time * 1000));
    }

    if (isEntry) {
      if (exits.length > 0) {
        const totalQty = exits.reduce((sum, e) => sum + e.qty, 0);
        const avgPrice = totalQty > 0
          ? exits.reduce((sum, e) => sum + e.price * e.qty, 0) / totalQty
          : exits[exits.length - 1].price;
        addRow('Exit', `${fmtPrice(avgPrice)} × ${fmtQty(totalQty)}`);
        const time = this.tradeEventTime(exits[exits.length - 1]);
        if (time !== null) addRow('Exit time', utcDateTime.format(time * 1000));
      } else {
        addRow('Status', 'Open');
      }
    } else {
      addRow('Exit', `${fmtPrice(event.price)} × ${fmtQty(event.qty)}`);
      const time = this.tradeEventTime(event);
      if (time !== null) addRow('Exit time', utcDateTime.format(time * 1000));
    }

    const hasExitPnl = exits.some(e => typeof e.pnl === 'number' && isFinite(e.pnl));
    if (hasExitPnl) {
      const netPnl = exits.reduce((sum, e) => sum + (typeof e.pnl === 'number' && isFinite(e.pnl) ? e.pnl : 0), 0);
      const tone = netPnl > 0 ? 'qs-bs-positive' : netPnl < 0 ? 'qs-bs-negative' : undefined;
      let text = signedNumber.format(netPnl);
      if (entry && entry.qty > 0 && entry.price > 0) {
        const cost = Math.abs(entry.price * entry.qty);
        if (cost > 0) text += ` (${signedPercent.format((netPnl / cost) * 100)}%)`;
      }
      addRow('Net P&L', text, tone);
    }

    const commissions = (entry?.commission ?? 0)
      + exits.reduce((sum, e) => sum + (e.commission ?? 0), 0);
    if (commissions !== 0) addRow('Commission', plainNumber.format(commissions));
  }

  private showTradeTooltips(markers: TradeMarkerRender[]): void {
    const layer = this.ensureTradeTooltipLayer();
    layer.replaceChildren();
    for (const marker of markers) {
      const card = document.createElement('div');
      card.className = 'qs-trade-tooltip';
      card.setAttribute('role', 'tooltip');
      this.populateTradeTooltip(card, marker);
      layer.append(card);
    }
    layer.style.display = 'flex';
    const layerWidth = layer.offsetWidth;
    const layerHeight = layer.offsetHeight;
    const anchorX = markers[0].anchorX;
    const anchorY = markers.reduce((sum, m) => sum + m.anchorY, 0) / markers.length;
    let left = anchorX + 16;
    if (left + layerWidth > this.width - 6) left = anchorX - layerWidth - 16;
    left = Math.max(6, Math.min(left, Math.max(6, this.width - layerWidth - 6)));
    let top = anchorY - layerHeight / 2;
    top = Math.max(6, Math.min(top, Math.max(6, this.height - layerHeight - 6)));
    layer.style.left = `${Math.round(left)}px`;
    layer.style.top = `${Math.round(top)}px`;
  }

  private drawTradeMarkers(
    ctx: CanvasRenderingContext2D,
    indexToX: (i: number) => number,
    rect: PaneRect,
    displayStart: number,
    displayEnd: number,
  ): void {
    this.tradeMarkers = [];
    if (this.trades.length === 0) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.left, rect.top, rect.width, rect.height);
    ctx.clip();

    const { width: arrowW, height: arrowH } = MARKER_ARROW;
    const hw = arrowW / 2;
    const stemHw = 1.5;
    const headH = 7;
    // All markers share the bottom strip of the price pane; fills landing on the
    // same bar stack upward so they never overlap.
    const baseY = rect.bottom - 8;
    const stackStep = arrowH + 3;
    const stackByBar = new Map<number, number>();

    for (let eventIndex = 0; eventIndex < this.trades.length; eventIndex++) {
      const trade = this.trades[eventIndex];
      const isEntry = trade.kind === 'entry_filled';
      if (!isEntry && trade.kind !== 'exit_filled') continue;
      if (trade.barIndex < displayStart || trade.barIndex >= displayEnd) continue;
      if (!this.candles[trade.barIndex]) continue;

      const stackIndex = stackByBar.get(trade.barIndex) ?? 0;
      stackByBar.set(trade.barIndex, stackIndex + 1);
      const markerY = Math.max(rect.top + arrowH / 2 + 2, baseY - stackIndex * stackStep);
      const arrowTop = markerY - arrowH / 2;
      const arrowBottom = markerY + arrowH / 2;

      const x = indexToX(trade.barIndex);

      const long = trade.direction === 'buy';
      // Exit markers sit on the closing order's side: closing a long is a sell.
      const orderSide: 'buy' | 'sell' = isEntry ? trade.direction : (long ? 'sell' : 'buy');
      const arrowUp = orderSide === 'buy';
      const color = isEntry
        ? (orderSide === 'buy' ? TV_MARKER_COLORS.buy : TV_MARKER_COLORS.sell)
        : TV_MARKER_COLORS.exit;
      const key = `${eventIndex}:${trade.kind}:${trade.tradeId}:${trade.barIndex}:${trade.price}:${trade.time}`;
      const hovered = this.hoveredTradeKey !== null && this.hoveredCandleIndex === trade.barIndex;

      ctx.beginPath();
      if (arrowUp) {
        const wingY = arrowTop + headH;
        ctx.moveTo(x, arrowTop);
        ctx.lineTo(x + hw, wingY);
        ctx.lineTo(x + stemHw, wingY);
        ctx.lineTo(x + stemHw, arrowBottom);
        ctx.lineTo(x - stemHw, arrowBottom);
        ctx.lineTo(x - stemHw, wingY);
        ctx.lineTo(x - hw, wingY);
      } else {
        const wingY = arrowBottom - headH;
        ctx.moveTo(x, arrowBottom);
        ctx.lineTo(x - hw, wingY);
        ctx.lineTo(x - stemHw, wingY);
        ctx.lineTo(x - stemHw, arrowTop);
        ctx.lineTo(x + stemHw, arrowTop);
        ctx.lineTo(x + stemHw, wingY);
        ctx.lineTo(x + hw, wingY);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (hovered) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      this.tradeMarkers.push({
        eventIndex,
        event: trade,
        long,
        role: isEntry ? 'entry' : 'exit',
        orderSide,
        color,
        key,
        anchorX: x,
        anchorY: markerY,
      });
    }

    ctx.restore();
  }

  private drawLegend(
    ctx: CanvasRenderingContext2D,
    plots: Map<string, number[]>,
    plotColors: Map<string, string>,
    plotStyles: Map<string, string>,
    x: number, y: number,
    hoveredIndex: number = -1,
  ): void {
    let colorIdx = 0;
    let offsetY = y;

    for (const [title, values] of plots) {
      const color = plotColors.get(title) || PLOT_COLORS[colorIdx % PLOT_COLORS.length];
      const style = plotStyles.get(title);
      colorIdx++;

      // Use hovered bar value when available, otherwise fall back to last bar
      let displayVal: number;
      if (hoveredIndex >= 0 && hoveredIndex < values.length) {
        displayVal = values[hoveredIndex];
      } else {
        displayVal = values.length > 0 ? values[values.length - 1] : NaN;
      }
      const valStr = isNaN(displayVal) ? 'n/a' : fmtPrice(displayVal);

      // Style label suffix
      const styleLabels: Record<string, string> = {
        histogram: ' [hist]', area: ' [area]', stepline: ' [step]',
        cross: ' [x]', circles: ' [o]', line_with_markers: ' [+marker]', columns: ' [col]',
        stepline_diamond: ' [step-diamond]', stepline_square: ' [step-square]',
        stepline_round: ' [step-round]', areabr: ' [areabr]', candle: ' [candle]', linebr: ' [linebr]',
      };
      const styleLabel = style ? (styleLabels[style] ?? '') : '';
      const text = `${title}: ${valStr}${styleLabel}`;

      // Backdrop plate: the legend sits over the candles, so wicks must not
      // print through the text.
      ctx.font = '11px "JetBrains Mono", monospace';
      const textWidth = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(22, 27, 34, 0.85)';
      ctx.fillRect(x - 3, offsetY - 1, textWidth + 20, 16);

      // Color swatch — style-specific icon
      ctx.fillStyle = color;
      if (style === 'histogram') {
        ctx.fillRect(x, offsetY + 2, 3, 8);
        ctx.fillRect(x + 4, offsetY, 3, 10);
        ctx.fillRect(x + 8, offsetY + 4, 3, 6);
      } else if (style === 'area') {
        ctx.save();
        ctx.globalAlpha = 0.3;
        ctx.fillRect(x, offsetY, 10, 10);
        ctx.restore();
      } else if (style === 'stepline') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, offsetY + 8);
        ctx.lineTo(x + 5, offsetY + 8);
        ctx.lineTo(x + 5, offsetY + 2);
        ctx.lineTo(x + 10, offsetY + 2);
        ctx.stroke();
      } else if (style === 'cross') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x + 1, offsetY + 1);
        ctx.lineTo(x + 9, offsetY + 9);
        ctx.moveTo(x + 9, offsetY + 1);
        ctx.lineTo(x + 1, offsetY + 9);
        ctx.stroke();
      } else if (style === 'circles') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(x + 5, offsetY + 5, 4, 0, Math.PI * 2);
        ctx.stroke();
      } else if (style === 'line_with_markers') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, offsetY + 5);
        ctx.lineTo(x + 10, offsetY + 5);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x + 5, offsetY + 5, 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (style === 'columns') {
        ctx.fillRect(x, offsetY + 4, 4, 6);
        ctx.fillRect(x + 5, offsetY + 1, 4, 9);
      } else if (style === 'stepline_diamond') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, offsetY + 8); ctx.lineTo(x + 5, offsetY + 8);
        ctx.lineTo(x + 5, offsetY + 2); ctx.lineTo(x + 10, offsetY + 2);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.save(); ctx.translate(x + 5, offsetY + 5); ctx.rotate(Math.PI / 4);
        ctx.fillRect(-2, -2, 4, 4); ctx.restore();
      } else if (style === 'stepline_square') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, offsetY + 8); ctx.lineTo(x + 5, offsetY + 8);
        ctx.lineTo(x + 5, offsetY + 2); ctx.lineTo(x + 10, offsetY + 2);
        ctx.stroke();
        ctx.fillRect(x + 3, offsetY + 3, 4, 4);
      } else if (style === 'stepline_round') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, offsetY + 8); ctx.lineTo(x + 5, offsetY + 8);
        ctx.lineTo(x + 5, offsetY + 2); ctx.lineTo(x + 10, offsetY + 2);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(x + 5, offsetY + 5, 2.5, 0, Math.PI * 2); ctx.fill();
      } else if (style === 'areabr') {
        ctx.save();
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = color;
        ctx.fillRect(x, offsetY, 5, 10);
        ctx.fillStyle = '#E53935';
        ctx.fillRect(x + 5, offsetY, 5, 10);
        ctx.restore();
      } else if (style === 'candle') {
        ctx.fillStyle = color;
        ctx.fillRect(x + 3, offsetY + 3, 4, 4);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 5, offsetY + 1); ctx.lineTo(x + 5, offsetY + 3);
        ctx.moveTo(x + 5, offsetY + 7); ctx.lineTo(x + 5, offsetY + 9);
        ctx.stroke();
      } else if (style === 'linebr') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, offsetY + 5); ctx.lineTo(x + 4, offsetY + 5);
        ctx.moveTo(x + 6, offsetY + 5); ctx.lineTo(x + 10, offsetY + 5);
        ctx.stroke();
      } else {
        ctx.fillRect(x, offsetY, 10, 10);
      }

      // Text
      ctx.fillStyle = COLORS.textPrimary;
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(text, x + 14, offsetY + 9);

      offsetY += 16;
    }
  }

  private drawPaneDivider(
    ctx: CanvasRenderingContext2D,
    y: number,
    left: number,
    right: number,
    active = false,
  ): void {
    this.dividerY = y;
    ctx.strokeStyle = active ? '#58a6ff' : COLORS.divider;
    ctx.lineWidth = active ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }

  // ── Divider Drag Handling ───────────────────────────────────────────

  private onDividerMouseDown = (e: MouseEvent): void => {
    if (!this.hasOscillators) return;
    const rect = this.canvas.getBoundingClientRect();
    const mouseY = e.clientY - rect.top;
    if (Math.abs(mouseY - this.dividerY) <= DIVIDER_HIT) {
      this.isDraggingDivider = true;
      this.canvas.style.cursor = 'row-resize';
      e.preventDefault();
    }
  };

  private onDividerMouseMove = (e: MouseEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    const mouseY = e.clientY - rect.top;

    if (this.isDraggingDivider) {
      const chartTop = MARGIN.top;
      const chartBottom = this.height - MARGIN.bottom;
      const totalH = chartBottom - chartTop;
      let ratio = (mouseY - chartTop) / totalH;
      ratio = Math.max(0.15, Math.min(0.90, ratio));
      this.mainPaneRatio = ratio;
      localStorage.setItem('qs-chart-pane-ratio', String(ratio));
      this.scheduleRedraw();
    } else if (this.hasOscillators) {
      const hovered = Math.abs(mouseY - this.dividerY) <= DIVIDER_HIT;
      if (hovered !== this.isDividerHovered) {
        this.isDividerHovered = hovered;
        this.canvas.style.cursor = hovered ? 'row-resize' : 'default';
        this.scheduleRedraw();
      }
    }
  };

  private onDividerMouseUp = (): void => {
    if (this.isDraggingDivider) {
      this.isDraggingDivider = false;
      this.canvas.style.cursor = this.isDividerHovered ? 'row-resize' : 'default';
      this.scheduleRedraw();
    }
  };

  // ── Viewport Pan Handlers ─────────────────────────────────────────────

  private onPanMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0 || this.candles.length === 0) return;
    // Ignore if clicking on the divider or go-live button
    if (this.isDividerHovered) return;
    if (this.hitGoLiveButton(e)) { this.resetViewport(); return; }

    e.preventDefault();
    this.clearTradeMarkerHover();
    this.isPanning = true;
    this.panStartX = e.clientX;
    this.panStartOffset = this.viewportOffset;
    this.canvas.style.cursor = 'grabbing';
    this.scheduleRedraw();
  };

  private onPanMouseMove = (e: MouseEvent): void => {
    if (!this.isPanning || !this.cachedLayout) return;

    const dx = e.clientX - this.panStartX;
    const barsDragged = Math.round(dx / this.cachedLayout.candleStep);
    // Dragging right → older data (increase offset)
    // Dragging left  → newer data (decrease offset)
    const newOffset = Math.max(0, this.panStartOffset + barsDragged);
    if (newOffset !== this.viewportOffset) {
      this.viewportOffset = newOffset;
      this.scheduleRedraw();
      // Check for history fetch during drag (like CandleScript)
      // so data starts loading as user pans toward the edge
      this.checkHistoryFetch();
    }
  };

  private onPanMouseUp = (): void => {
    if (!this.isPanning) return;
    this.isPanning = false;
    this.canvas.style.cursor = this.viewportOffset > 0 ? 'grab' : 'crosshair';
    this.scheduleRedraw();

    // Emit scroll-end event and check for history fetch
    this.emitScrollEndEvent();
    this.checkHistoryFetch();
  };

  private onDoubleClick = (): void => {
    this.resetViewport();
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.candles.length === 0) return;
    e.preventDefault();
    this.clearTradeMarkerHover();

    // Zoom: adjust visibleBarCount
    const zoomDelta = e.deltaY > 0 ? 1.1 : 0.9; // scroll down = zoom out
    const currentVisible = this.visibleBarCount > 0
      ? this.visibleBarCount
      : (this.cachedLayout ? this.cachedLayout.displayEnd - this.cachedLayout.displayStart : this.candles.length);
    let newVisible = Math.round(currentVisible * zoomDelta);

    // Clamp: min 10 bars, max all bars
    newVisible = Math.max(10, Math.min(this.candles.length, newVisible));

    this.visibleBarCount = newVisible;

    // Clamp viewportOffset so zoom never exposes blank area on either side.
    // When zooming out (window grows), shift the viewport right to keep displayStart ≥ 0,
    // filling in more bars on the right if data is available there.
    const maxFitBars = this.cachedLayout
      ? Math.floor((this.cachedLayout.chartRight - this.cachedLayout.chartLeft) / MIN_CANDLE_STEP)
      : this.candles.length;
    const effectiveWindow = this.visibleBarCount > 0
      ? this.visibleBarCount
      : Math.min(this.candles.length, Math.max(1, maxFitBars));
    const maxOffset = Math.max(0, this.candles.length - effectiveWindow);
    this.viewportOffset = Math.min(this.viewportOffset, maxOffset);

    this.scheduleRedraw();
  };

  // ── Go-Live Button ────────────────────────────────────────────────────

  private drawGoLiveButton(
    ctx: CanvasRenderingContext2D,
    rect: PaneRect,
  ): void {
    const btnSize = 26;
    const btnX = rect.right - btnSize - 4;
    const btnY = rect.bottom - btnSize - 4;

    ctx.fillStyle = 'rgba(41, 98, 255, 0.15)';
    ctx.strokeStyle = '#2962ff';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(btnX, btnY, btnSize, btnSize, 3);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#2962ff';
    ctx.font = '14px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('\u23E9', btnX + btnSize / 2, btnY + btnSize / 2 + 1);
    ctx.textBaseline = 'alphabetic';
  }

  private hitGoLiveButton(e: MouseEvent): boolean {
    if (this.viewportOffset === 0 || !this.cachedLayout) return false;
    const rect = this.canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const { chartRight, mainBottom } = this.cachedLayout;
    const btnSize = 26;
    const btnX = chartRight - btnSize - 4;
    const btnY = mainBottom - btnSize - 4;
    return mx >= btnX && mx <= btnX + btnSize && my >= btnY && my <= btnY + btnSize;
  }

  // ── History Fetch ─────────────────────────────────────────────────────

  private checkHistoryFetch(): void {
    if (this.isLoadingHistory || !this.onFetchHistory || this.candles.length === 0) return;

    // Enforce 500ms cooldown
    const now = Date.now();
    if (now - this.lastFetchTime < 500) return;

    // Compute current displayStart from live viewport state (not cached layout,
    // which may be stale during drag before the redraw completes).
    const maxFitBars = this.cachedLayout
      ? Math.floor((this.cachedLayout.chartRight - this.cachedLayout.chartLeft) / MIN_CANDLE_STEP)
      : 0;
    const windowSize = this.visibleBarCount > 0
      ? this.visibleBarCount
      : Math.min(this.candles.length, Math.max(1, maxFitBars));
    const rightEdge = Math.min(this.candles.length, this.candles.length - this.viewportOffset);
    const displayStart = rightEdge - windowSize;

    // Trigger fetch when blank area appears on the left (displayStart ≤ 0)
    if (displayStart <= 0) {
      this.fetchHistory();
    }
  }

  private async fetchHistory(): Promise<void> {
    if (this.isLoadingHistory || !this.onFetchHistory || this.candles.length === 0) return;

    this.isLoadingHistory = true;
    this.lastFetchTime = Date.now();
    this.scheduleRedraw(); // show loading indicator

    const beforeTimestamp = this.candles[0].time;
    const firstOpenPrice = this.candles[0].open;
    const visibleCount = this.visibleBarCount > 0
      ? this.visibleBarCount
      : (this.cachedLayout ? this.cachedLayout.displayEnd - this.cachedLayout.displayStart : this.candles.length);

    try {
      const newBars = await this.onFetchHistory(beforeTimestamp, visibleCount, firstOpenPrice);
      if (newBars && newBars.length > 0) {
        this.prependBars(newBars);
      }
    } finally {
      this.isLoadingHistory = false;
      this.scheduleRedraw();
    }
  }

  // ── Scroll-End Event Emission ─────────────────────────────────────────

  private emitScrollEndEvent(): void {
    if (this.scrollEndListeners.length === 0 || this.candles.length === 0) return;
    if (!this.cachedLayout) return;

    const { displayStart, displayEnd } = this.cachedLayout;
    const clampedStart = Math.max(0, displayStart);
    const event: ViewportScrollEndEvent = {
      beforeTimestamp: this.candles[clampedStart].time,
      visibleCount: displayEnd - displayStart,
      isAtLiveEdge: this.viewportOffset === 0,
    };

    for (const listener of this.scrollEndListeners) {
      listener(event);
    }
  }

  // ── Crosshair & OHLC Header Rendering ─────────────────────────────────────

  private drawCrosshairAndOHLCHeader(
    ctx: CanvasRenderingContext2D,
    layout: { main: PaneRect; oscillator?: PaneRect },
    indexToX: (i: number) => number,
  ): void {
    const idx = this.hoveredCandleIndex;
    if (idx < 0 || idx >= this.candles.length) return;

    const x = indexToX(idx);

    // Vertical crosshair line
    ctx.strokeStyle = 'rgba(139, 148, 158, 0.5)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x, layout.main.top);
    ctx.lineTo(x, this.height - MARGIN.bottom);
    ctx.stroke();
    ctx.setLineDash([]);

    // Horizontal crosshair line (main pane only)
    if (this.mouseY >= layout.main.top && this.mouseY <= layout.main.bottom) {
      ctx.strokeStyle = 'rgba(139, 148, 158, 0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(layout.main.left, this.mouseY);
      ctx.lineTo(layout.main.right, this.mouseY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Fixed OHLC header at top-left of main pane
    this.drawOHLCHeader(ctx, layout.main, idx);
  }

  // ── Fixed OHLC Header ────────────────────────────────────────────────────

  /**
   * Draw a fixed OHLC header at the top-left of the main pane.
   * Shows O, H, L, C values (and V if non-zero/non-null) for the hovered candle.
   * Format: O 1.13082  H 1.13364  L 1.12120  C 1.12290
   */
  private drawOHLCHeader(
    ctx: CanvasRenderingContext2D,
    mainRect: PaneRect,
    candleIdx: number,
  ): void {
    const candle = this.candles[candleIdx];
    if (!candle) return;

    const isUp = candle.close >= candle.open;
    const valueColor = isUp ? COLORS.upCandle : COLORS.downCandle;

    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';

    let x = mainRect.left + 8;
    const y = mainRect.top - 6;
    const labelGap = 2; // space between "O:" and value
    const fieldGap = 12; // two-space gap between fields (approx)

    // O
    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText('O:', x, y);
    x += ctx.measureText('O:').width + labelGap;
    ctx.fillStyle = valueColor;
    ctx.fillText(fmtPrice(candle.open), x, y);
    x += ctx.measureText(fmtPrice(candle.open)).width + fieldGap;

    // H
    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText('H:', x, y);
    x += ctx.measureText('H:').width + labelGap;
    ctx.fillStyle = valueColor;
    ctx.fillText(fmtPrice(candle.high), x, y);
    x += ctx.measureText(fmtPrice(candle.high)).width + fieldGap;

    // L
    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText('L:', x, y);
    x += ctx.measureText('L:').width + labelGap;
    ctx.fillStyle = valueColor;
    ctx.fillText(fmtPrice(candle.low), x, y);
    x += ctx.measureText(fmtPrice(candle.low)).width + fieldGap;

    // C
    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText('C:', x, y);
    x += ctx.measureText('C:').width + labelGap;
    ctx.fillStyle = valueColor;
    ctx.fillText(fmtPrice(candle.close), x, y);

    // V (only if non-null and non-zero)
    if (candle.volume !== null && candle.volume !== 0) {
      x += ctx.measureText(fmtPrice(candle.close)).width + fieldGap;
      ctx.fillStyle = COLORS.textSecondary;
      ctx.fillText('V:', x, y);
      x += ctx.measureText('V:').width + labelGap;
      ctx.fillStyle = COLORS.textPrimary;
      ctx.fillText(candle.volume.toFixed(0), x, y);
    }
  }

  // ── Crosshair Event Handlers ────────────────────────────────────────────

  private onCrosshairMouseMove = (e: MouseEvent): void => {
    if (!this.cachedLayout || this.candles.length === 0 || this.isPanning) return;

    const rect = this.canvas.getBoundingClientRect();
    this.mouseX = e.clientX - rect.left;
    this.mouseY = e.clientY - rect.top;
    this.isMouseOver = true;

    // Find which candle is hovered
    const { displayStart, displayEnd, candleStep, chartLeft } = this.cachedLayout;
    const relX = this.mouseX - chartLeft;
    const barOffset = Math.floor(relX / candleStep);
    const idx = displayStart + barOffset;

    if (idx >= 0 && idx < this.candles.length && idx >= displayStart && idx < displayEnd) {
      this.hoveredCandleIndex = idx;
    } else {
      this.hoveredCandleIndex = -1;
    }

    const barTrades = this.hoveredCandleIndex >= 0
      ? this.tradeMarkers.filter(m => m.event.barIndex === this.hoveredCandleIndex)
      : [];
    const tradeKey = barTrades.length > 0 ? barTrades.map(m => m.key).join('|') : null;
    if (tradeKey !== this.hoveredTradeKey) {
      this.hoveredTradeKey = tradeKey;
      if (barTrades.length > 0) {
        this.showTradeTooltips(barTrades);
      } else if (this.tradeTooltipLayer) {
        this.tradeTooltipLayer.style.display = 'none';
      }
    }
    if (!this.isDividerHovered && !this.isPanning) {
      this.canvas.style.cursor = this.viewportOffset > 0 ? 'grab' : 'crosshair';
    }

    this.scheduleRedraw();
  };

  private onCrosshairMouseLeave = (): void => {
    this.isMouseOver = false;
    this.hoveredCandleIndex = -1;
    this.clearTradeMarkerHover();
    this.scheduleRedraw();
  };

  // ── Cleanup ─────────────────────────────────────────────────────────

  destroy(): void {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.tradeMarkers = [];
    this.clearTradeMarkerHover();
    if (this.tradeTooltipLayer) {
      this.tradeTooltipLayer.remove();
      this.tradeTooltipLayer = null;
    }
    this.canvas.removeEventListener('mousedown', this.onDividerMouseDown);
    this.canvas.removeEventListener('mousemove', this.onDividerMouseMove);
    document.removeEventListener('mouseup', this.onDividerMouseUp);
    this.canvas.removeEventListener('mousedown', this.onPanMouseDown);
    this.canvas.removeEventListener('mousemove', this.onPanMouseMove);
    document.removeEventListener('mouseup', this.onPanMouseUp);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('mousemove', this.onCrosshairMouseMove);
    this.canvas.removeEventListener('mouseleave', this.onCrosshairMouseLeave);
    this.scrollEndListeners = [];
  }
}
