import { useState } from 'react';
import type { LabsReportModel } from '@quantscript/sim-broker';

type EquityCurve = (NonNullable<LabsReportModel['equityCurve']>[number] & { benchmarkEquity?: number })[];

export function buildReportSeries(curve: EquityCurve, initialCapital: number) {
  let equityPeak = initialCapital;
  let realizedPeak = initialCapital;
  return curve.map(({ time, equity, netProfit }) => {
    const realizedEquity = initialCapital + netProfit;
    equityPeak = Math.max(equityPeak, equity);
    realizedPeak = Math.max(realizedPeak, realizedEquity);
    return { time, equity, floatingDrawdown: equity - equityPeak, realizedDrawdown: realizedEquity - realizedPeak };
  });
}

const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeZone: 'UTC' });

function formatTime(time: number, short = false) {
  return (short ? shortDate : date).format(time * 1000);
}

function Plot({ title, series, x, selected, min, max, currency }: {
  title: string;
  series: { values: number[]; kind: string }[];
  x: number[];
  selected: number;
  min: number;
  max: number;
  currency: string;
}) {
  const y = (value: number) => max === min ? 50 : 4 + 92 * (max - value) / (max - min);
  return (
    <section className="qs-report-plot" aria-label={title}>
      <h3>{title} <small>{currency}</small></h3>
      <div className="qs-report-plot-body">
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          {[4, 50, 96].map(tick => (
            <line key={tick} className="qs-report-gridline" x1="0" x2="1000" y1={tick} y2={tick} />
          ))}
          {series.map(({ values, kind }) => (
            <polyline key={kind} className={kind}
              points={values.map((value, i) => `${x[i]},${y(value)}`).join(' ')} />
          ))}
          <line className="qs-report-cursor" x1={x[selected]} x2={x[selected]} y1="0" y2="100" />
          {series.map(({ values, kind }) => (
            <line key={kind} className={`${kind} qs-report-point`}
              x1={x[selected]} x2={x[selected]} y1={y(values[selected])} y2={y(values[selected])} />
          ))}
        </svg>
        <div className="qs-report-y-axis" aria-hidden="true">
          <span>{money.format(max)}</span>
          <span>{money.format(min)}</span>
        </div>
      </div>
    </section>
  );
}

export function ReportCharts({ curve, initialCapital, currency }: {
  curve: EquityCurve;
  initialCapital: number;
  currency: string;
}) {
  const [pointIndex, setPointIndex] = useState<number | null>(null);
  if (!curve.length) return <p className="qs-bs-note">No equity samples are available for this run.</p>;

  const points = buildReportSeries(curve, initialCapital);
  const start = points[0];
  const end = points[points.length - 1];
  const selected = Math.min(pointIndex ?? points.length - 1, points.length - 1);
  const current = points[selected];
  const x = points.map(({ time }) => end.time === start.time ? 500 : 1000 * (time - start.time) / (end.time - start.time));
  const equity = points.map(point => point.equity);
  const benchmark = curve.map(point => point.benchmarkEquity ?? NaN);
  const hasBenchmark = benchmark.every(Number.isFinite);
  const equitySeries = [{ values: equity, kind: 'qs-report-equity' }];
  if (hasBenchmark) equitySeries.push({ values: benchmark, kind: 'qs-report-benchmark' });
  const bounds = hasBenchmark ? benchmark.reduce(
    ({ min, max }, value) => ({ min: Math.min(min, value), max: Math.max(max, value) }),
    { min: Math.min(equity.reduce((a, b) => Math.min(a, b)), initialCapital), max: Math.max(equity.reduce((a, b) => Math.max(a, b)), initialCapital) },
  ) : null;
  const floating = points.map(point => point.floatingDrawdown);
  const realized = points.map(point => point.realizedDrawdown);
  const peak = points.reduce((best, point) => point.equity > best.equity ? point : best);
  const low = points.reduce((best, point) => point.equity < best.equity ? point : best);
  const worst = points.reduce((best, point) => point.floatingDrawdown < best.floatingDrawdown ? point : best);
  const realizedLow = realized.reduce((min, value) => Math.min(min, value), 0);

  return (
    <figure className="qs-report-charts" aria-label="Backtest equity and drawdown">
      <figcaption>Performance over time</figcaption>
      <dl className="qs-report-extrema">
        {([['First sample', start], ['Final equity', end], ['Highest equity', peak], ['Lowest equity', low]] as const).map(([label, point]) => (
          <div key={label}><dt>{label}</dt><dd>{money.format(point.equity)} <small>{formatTime(point.time)} UTC</small></dd></div>
        ))}
      </dl>
      <Plot title="Equity" series={equitySeries} x={x}
        selected={selected} min={bounds?.min ?? Math.min(low.equity, initialCapital)} max={bounds?.max ?? Math.max(peak.equity, initialCapital)} currency={currency} />
      {hasBenchmark ? <p className="qs-bs-note">Strategy equity and dashed Buy &amp; Hold: {money.format(benchmark.at(-1)!)} final value. Same-window closes, normalized to initial capital, excluding fees, financing and dividends. Both series are marked at the end of the window.</p> : <p className="qs-bs-note">Buy &amp; Hold unavailable for this run.</p>}
      <Plot title="Drawdown from peak" series={[
        { values: floating, kind: 'qs-report-floating' },
        { values: realized, kind: 'qs-report-realized' },
      ]} x={x} selected={selected} min={Math.min(worst.floatingDrawdown, realizedLow)} max={0} currency={currency} />
      <div className="qs-report-time-axis" aria-hidden="true">
        <span>{formatTime(start.time, true)}</span><span>UTC</span><span>{formatTime(end.time, true)}</span>
      </div>
      <div className="qs-report-legend">
        <span>Drawdown including floating P&amp;L</span><span>Realized-only drawdown (dashed)</span>
      </div>
      <label className="qs-report-scrubber">
        Inspect time
        <input type="range" min={0} max={points.length - 1} step={1} value={selected}
          disabled={points.length === 1} aria-valuetext={`${formatTime(current.time)} UTC`}
          onChange={event => setPointIndex(event.currentTarget.valueAsNumber)} />
      </label>
      <output className="qs-report-readout">
        {formatTime(current.time)} UTC · Equity {money.format(current.equity)}{hasBenchmark && ` · Buy & Hold ${money.format(benchmark[selected])}`} · Including floating P&amp;L {money.format(current.floatingDrawdown)} · Realized only {money.format(current.realizedDrawdown)}
      </output>
      <p className="qs-bs-note">Drawdown is plotted below zero in account currency. Each peak starts at initial capital. The summary reports the largest amount and percentage independently.</p>
    </figure>
  );
}
