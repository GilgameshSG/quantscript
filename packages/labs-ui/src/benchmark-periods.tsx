import type { LabsReportModel } from '@quantscript/sim-broker';

type Point = NonNullable<LabsReportModel['equityCurve']>[number] & { benchmarkEquity?: number };

export interface BenchmarkBucket {
  /** UTC calendar month, YYYY-MM. */
  month: string;
  /** Strategy equity return over the bucket, in percent. */
  strategyReturn: number;
  /** Price-only Buy & Hold return over the bucket, in percent. */
  benchmarkReturn: number;
  /** Strategy minus Buy & Hold, in percentage points. */
  relative: number;
}

const pct = (end: number, start: number) => (end / start - 1) * 100;

/** Chain month-end equity vs month-end Buy & Hold. Returns null when the run
 * carries no usable benchmark series or a curve point lacks a finite
 * timestamp; every bucket starts where the previous ended. */
export function monthlyBenchmarkComparison(curve: readonly Point[] | undefined, initialCapital: number): BenchmarkBucket[] | null {
  if (!curve?.length || !(initialCapital > 0)) return null;
  if (!curve.every(point => Number.isFinite(point.time) && point.benchmarkEquity !== undefined && Number.isFinite(point.benchmarkEquity))) return null;
  const monthEnds: { month: string; equity: number; benchmark: number }[] = [];
  for (const point of curve) {
    const month = new Date(point.time * 1000).toISOString().slice(0, 7);
    const last = monthEnds[monthEnds.length - 1];
    if (last && last.month === month) {
      last.equity = point.equity;
      last.benchmark = point.benchmarkEquity!;
    } else {
      monthEnds.push({ month, equity: point.equity, benchmark: point.benchmarkEquity! });
    }
  }
  let equityStart = initialCapital;
  let benchmarkStart = initialCapital;
  return monthEnds.map(({ month, equity, benchmark }) => {
    const bucket: BenchmarkBucket = {
      month,
      strategyReturn: pct(equity, equityStart),
      benchmarkReturn: pct(benchmark, benchmarkStart),
      relative: 0,
    };
    bucket.relative = bucket.strategyReturn - bucket.benchmarkReturn;
    equityStart = equity;
    benchmarkStart = benchmark;
    return bucket;
  });
}

const signed = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(2)}`;

export function BenchmarkPeriods({ curve, initialCapital }: {
  curve: readonly Point[] | undefined;
  initialCapital: number;
}) {
  const rows = monthlyBenchmarkComparison(curve, initialCapital);
  return <section aria-label="Relative performance by month" className="qs-bs-section">
    <h3>Relative performance by month</h3>
    {!rows ? <p className="qs-bs-note">Buy &amp; Hold comparison unavailable for this run.</p> : <>
      <p className="qs-bs-note">Strategy equity vs price-only Buy &amp; Hold, chained month by month (UTC) from initial capital. Equity includes floating P&amp;L; Buy &amp; Hold is normalised to the same initial capital.</p>
      <table className="qs-benchmark-table">
        <thead><tr><th>Month (UTC)</th><th>Strategy</th><th>Buy &amp; Hold</th><th>Difference</th></tr></thead>
        <tbody>{rows.map(row => (
          <tr key={row.month}>
            <td>{row.month}</td>
            <td className={row.strategyReturn >= 0 ? 'qs-bs-positive' : 'qs-bs-negative'}>{signed(row.strategyReturn)}%</td>
            <td>{signed(row.benchmarkReturn)}%</td>
            <td className={row.relative >= 0 ? 'qs-bs-positive' : 'qs-bs-negative'}>{signed(row.relative)} pp</td>
          </tr>
        ))}</tbody>
      </table>
      <p className="qs-bs-note">Both sides are price-only: the candle series carries no dividend or split adjustments, so a dividend-adjusted comparison is unavailable.</p>
    </>}
  </section>;
}
