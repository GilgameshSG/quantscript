// Canonical trading sessions: rest-window derivation and rest wake-up timing.
//
// The rest window decides whether a Durable Object sleeps through a closure or
// keeps waking on cadence, refetching its whole candle window for nothing. Until
// now only whole empty weekdays counted, so XAUUSD's nightly 20:59-22:00 UTC
// closure was invisible: ~288 cycle.no_pending rows per day per deployment.
//
// Everything here is pinned against absolute instants with an injected `nowMs`,
// so a weekday index that silently shifts a closure by an hour fails a test
// instead of shipping. Times are verified against live broker data:
//   XAUUSD (both Bruno and MT5, server clock +03:00): Sun/Sat closed,
//     Mon-Fri 01:00-23:59 -> nightly gap 20:59Z-22:00Z, weekend Fri 20:59Z ->
//     Mon 22:00Z.
//   BTCUSD (MT5): all seven days 00:00-23:59 -> genuinely 24/7.

import { describe, expect, it } from 'vitest';
import {
  CANONICAL_SESSION_DAYS,
  MAX_REST_WAKE_JITTER_MS,
  MIN_REST_MS,
  NO_SESSIONS,
  REST_HORIZON_DAYS,
  REST_WAKE_BUFFER_MS,
  computeNextRestWindow,
  computeRestWakeTime,
  sessionStatusAt,
  type CanonicalSessionDay,
  type CanonicalSessionInterval,
  type CanonicalSymbolSessions,
} from '../src/sessions.ts';

const UTC = (y: number, mo: number, d: number, h = 0, mi = 0): number =>
  Date.UTC(y, mo, d, h, mi);

/** 2026-09-02 is a Wednesday, 09-04 a Friday, 09-05 a Saturday, 09-07 a Monday. */
const WED_2 = UTC(2026, 8, 2);
const THU_3 = UTC(2026, 8, 3);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;

/** Build a full weekly payload; any day left out is closed all day. */
function schedule(
  days: Partial<Record<CanonicalSessionDay, CanonicalSessionInterval[]>>,
  timeZoneOffset = '+03:00',
): CanonicalSymbolSessions {
  const payload = { timeZoneOffset } as CanonicalSymbolSessions;
  for (const day of CANONICAL_SESSION_DAYS) payload[day] = days[day] ?? [];
  return payload;
}

/** XAUUSD on either broker: Sun/Sat closed, Mon-Fri 01:00-23:59 server-local. */
const XAUUSD = schedule({
  mon: [{ start: '01:00', end: '23:59' }],
  tue: [{ start: '01:00', end: '23:59' }],
  wed: [{ start: '01:00', end: '23:59' }],
  thu: [{ start: '01:00', end: '23:59' }],
  fri: [{ start: '01:00', end: '23:59' }],
});

/** BTCUSD: quotes all day, every day. */
const BTCUSD = schedule(
  Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [d, [{ start: '00:00', end: '23:59' }]])) as
    Record<CanonicalSessionDay, CanonicalSessionInterval[]>,
);

/** A 24/5 symbol (EURUSD on these brokers): all day weekdays, closed Sat/Sun. */
const ALL_DAY: CanonicalSessionInterval[] = [{ start: '00:00', end: '23:59' }];
const EURUSD = schedule({
  mon: ALL_DAY,
  tue: ALL_DAY,
  wed: ALL_DAY,
  thu: ALL_DAY,
  fri: ALL_DAY,
});

describe('computeNextRestWindow — intraday gaps', () => {
  it('reports the nightly closure while the market is shut', () => {
    // Wed 21:30Z is 00:30 server-local Thursday: Wed's block closed at 20:59Z,
    // Thursday's opens at 22:00Z.
    const window = computeNextRestWindow(XAUUSD, WED_2 + 21 * 3600_000 + 30 * 60_000);

    expect(window).toEqual({
      restStart: WED_2 + 20 * 3600_000 + 59 * 60_000,
      restEnd: WED_2 + 22 * 3600_000,
    });
  });

  it('reports tonight upcoming closure rather than jumping to the weekend', () => {
    const window = computeNextRestWindow(XAUUSD, WED_2 + 12 * 3600_000);

    expect(window).toEqual({
      restStart: WED_2 + 20 * 3600_000 + 59 * 60_000,
      restEnd: WED_2 + 22 * 3600_000,
    });
    // A future window is legal: the caller only sleeps while now is inside it.
    expect(window!.restStart).toBeGreaterThan(WED_2 + 12 * 3600_000);
  });

  it('finds a lunch-break gap inside a single day', () => {
    const lunch = schedule({
      ...Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [d, [
        { start: '01:00', end: '12:00' },
        { start: '13:00', end: '23:59' },
      ]])),
    } as Partial<Record<CanonicalSessionDay, CanonicalSessionInterval[]>>);

    // Wed 09:30Z = 12:30 local, inside the 12:00-13:00 break.
    const window = computeNextRestWindow(lunch, WED_2 + 9 * 3600_000 + 30 * 60_000);

    expect(window).toEqual({ restStart: WED_2 + 9 * 3600_000, restEnd: WED_2 + 10 * 3600_000 });
  });

  it('does not invent a zero-length gap where two sessions touch', () => {
    const touching = schedule(
      Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [d, [
        { start: '01:00', end: '12:00' },
        { start: '12:00', end: '23:59' },
      ]])) as Record<CanonicalSessionDay, CanonicalSessionInterval[]>,
    );

    const window = computeNextRestWindow(touching, WED_2 + 12 * 3600_000);

    // Merged into one open block: the only gap is the nightly one, not noon.
    expect(window).toEqual({
      restStart: WED_2 + 20 * 3600_000 + 59 * 60_000,
      restEnd: WED_2 + 22 * 3600_000,
    });
  });
});

describe('computeNextRestWindow — whole-day and multi-day closures', () => {
  it('still resolves the weekend, which is what the old branch did', () => {
    // Fri 21:30Z = Sat 00:30 local: Friday closed at 20:59Z, Monday opens at
    // 22:00Z on Sunday's date.
    const window = computeNextRestWindow(XAUUSD, UTC(2026, 8, 4, 21, 30));

    expect(window!.restEnd).toBe(UTC(2026, 8, 6, 22, 0));
    // The new answer is the true close (Fri 20:59Z); the old one reported the
    // start of the empty weekday (Fri 21:00Z). Both precede `now`, so the sleep
    // decision is unchanged — only the reported rest_start gets more honest.
    expect(window!.restStart).toBe(UTC(2026, 8, 4, 20, 59));
    expect(window!.restStart).toBeLessThan(UTC(2026, 8, 4, 21, 30));
  });

  it('spans a multi-day holiday into the next open day', () => {
    const holiday = schedule({
      mon: [{ start: '01:00', end: '23:59' }],
      tue: [{ start: '01:00', end: '23:59' }],
      wed: [{ start: '01:00', end: '23:59' }],
      // Thu/Fri closed for reasons other than the weekend.
    });

    const window = computeNextRestWindow(holiday, WED_2 + 12 * 3600_000);

    expect(window).toEqual({
      restStart: WED_2 + 20 * 3600_000 + 59 * 60_000,
      restEnd: UTC(2026, 8, 6, 22, 0),
    });
  });

  it('reports a close days before now, which a forward-only scan cannot', () => {
    // Sun 12:00Z is mid-weekend: Friday closed two days earlier, Monday opens at
    // Sun 22:00Z. The rest start has to come from the backward half of the
    // horizon, or every cycle would report a fresh closure with no start time.
    const window = computeNextRestWindow(XAUUSD, UTC(2026, 8, 6, 12, 0));

    expect(window).toEqual({
      restStart: UTC(2026, 8, 4, 20, 59),
      restEnd: UTC(2026, 8, 6, 22, 0),
    });
  });

  it('finds a 24/5 weekend rest before it begins', () => {
    // Weekday boundaries leave a one-minute artifact each, so the scan has to
    // pass them all and land on Friday's close rather than calling it 24/7.
    const window = computeNextRestWindow(EURUSD, WED_2 + 12 * HOUR);

    expect(window).toEqual({
      restStart: WED_2 + 2 * DAY + 20 * HOUR + 59 * MIN, // Fri 20:59Z
      restEnd: WED_2 + 4 * DAY + 21 * HOUR,              // Mon 00:00 local
    });
    expect(window!.restStart).toBeGreaterThan(WED_2 + 12 * HOUR);
  });

  it('finds the same 24/5 rest from inside the weekend', () => {
    // Sun 12:00Z: Friday's close is two days back, Monday 00:00 local is nine
    // hours forward — one gap has to span both halves of the horizon.
    const window = computeNextRestWindow(EURUSD, UTC(2026, 8, 6, 12, 0));

    expect(window).toEqual({
      restStart: WED_2 + 2 * DAY + 20 * HOUR + 59 * MIN,
      restEnd: WED_2 + 4 * DAY + 21 * HOUR,
    });
    expect(window!.restStart).toBeLessThan(UTC(2026, 8, 6, 12, 0));
  });
});

describe('computeNextRestWindow — 24/7 symbols and the minimum gap', () => {
  it('returns null for a symbol open all seven days (the 1-minute midnight artifact)', () => {
    expect(computeNextRestWindow(BTCUSD, WED_2 + 12 * 3600_000)).toBeNull();
  });

  it('returns null when no day has any session', () => {
    expect(computeNextRestWindow(schedule({}), WED_2 + 12 * 3600_000)).toBeNull();
  });

  it('treats a gap just under MIN_REST_MS as no closure at all', () => {
    // Every day open 00:00-23:31 leaves a 29-minute gap at local midnight.
    const almost = schedule(
      Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [
        d, [{ start: '00:00', end: '23:31' }],
      ])) as Record<CanonicalSessionDay, CanonicalSessionInterval[]>,
    );
    expect(computeNextRestWindow(almost, WED_2 + 12 * 3600_000)).toBeNull();
  });

  it('treats a gap just over MIN_REST_MS as a real closure', () => {
    const justOver = schedule(
      Object.fromEntries(CANONICAL_SESSION_DAYS.map((d) => [
        d, [{ start: '00:00', end: '23:29' }],
      ])) as Record<CanonicalSessionDay, CanonicalSessionInterval[]>,
    );
    const window = computeNextRestWindow(justOver, WED_2 + 12 * 3600_000);

    expect(window!.restEnd - window!.restStart).toBe(31 * 60_000);
    expect(window!.restEnd - window!.restStart).toBeGreaterThanOrEqual(MIN_REST_MS);
  });

  it('skips short gaps and keeps looking forward for a real closure', () => {
    // Weekdays open but for a ten-minute lunch, weekend closed: from mid-week
    // the only qualifying gap is the long one, so the short breaks in between
    // must be skipped rather than returned as a rest.
    const lunch = [
      { start: '00:00', end: '12:00' },
      { start: '12:10', end: '23:59' },
    ];
    const brk = schedule({
      mon: lunch,
      tue: lunch,
      wed: lunch,
      thu: lunch,
      fri: lunch,
    });

    // Wed 06:00Z = 09:00 local, so the day's own break is still ahead.
    const window = computeNextRestWindow(brk, WED_2 + 6 * HOUR);

    expect(window).toEqual({
      restStart: WED_2 + 2 * DAY + 20 * HOUR + 59 * MIN, // Fri 20:59Z
      restEnd: WED_2 + 4 * DAY + 21 * HOUR,              // Sun 21:00Z
    });
  });

});

describe('computeNextRestWindow — server offset', () => {
  it('shifts a negative offset the right way (Mon 01:00 at -05:00 is 06:00Z)', () => {
    const west = schedule({
      mon: [{ start: '01:00', end: '23:59' }],
      tue: [{ start: '01:00', end: '23:59' }],
      wed: [{ start: '01:00', end: '23:59' }],
      thu: [{ start: '01:00', end: '23:59' }],
      fri: [{ start: '01:00', end: '23:59' }],
    }, '-05:00');

    // Wed 03:30Z sits inside Tuesday's block, which ends Wed 04:59Z.
    const window = computeNextRestWindow(west, WED_2 + 3 * 3600_000 + 30 * 60_000);

    expect(window).toEqual({
      restStart: WED_2 + 4 * 3600_000 + 59 * 60_000,
      restEnd: WED_2 + 6 * 3600_000,
    });
  });

  it('handles a half-hour offset', () => {
    const half = schedule({
      mon: [{ start: '01:00', end: '23:59' }],
      tue: [{ start: '01:00', end: '23:59' }],
      wed: [{ start: '01:00', end: '23:59' }],
      thu: [{ start: '01:00', end: '23:59' }],
      fri: [{ start: '01:00', end: '23:59' }],
    }, '+05:30');

    // Wed 18:00Z is 23:30 local: inside Wednesday, which closes at 18:29Z.
    const window = computeNextRestWindow(half, WED_2 + 18 * 3600_000);

    expect(window).toEqual({
      restStart: WED_2 + 18 * 3600_000 + 29 * 60_000,
      restEnd: WED_2 + 19 * 3600_000 + 30 * 60_000,
    });
  });

  it('falls back to UTC when the offset label is unparseable', () => {
    const broken = { ...XAUUSD, timeZoneOffset: 'Europe/Athens' };
    // Treated as a +00:00 server, so Wednesday now runs 01:00Z-23:59Z.
    const window = computeNextRestWindow(broken as CanonicalSymbolSessions, WED_2 + 12 * 3600_000);

    expect(window).toEqual({
      restStart: WED_2 + 23 * 3600_000 + 59 * 60_000,
      restEnd: THU_3 + 3600_000,
    });
  });
});

describe('computeNextRestWindow — malformed schedule rows', () => {
  it('parses unpadded HH:MM', () => {
    const unpadded = schedule({
      mon: [{ start: '1:5', end: '23:59' }],
      tue: [{ start: '1:5', end: '23:59' }],
      wed: [{ start: '1:5', end: '23:59' }],
      thu: [{ start: '1:5', end: '23:59' }],
      fri: [{ start: '1:5', end: '23:59' }],
    });

    // Opens 65 minutes past local midnight, i.e. 22:05Z on the prior UTC day.
    const window = computeNextRestWindow(unpadded, UTC(2026, 8, 1, 23, 0));

    expect(window).toEqual({
      restStart: WED_2 + 20 * 3600_000 + 59 * 60_000,
      restEnd: WED_2 + 22 * 3600_000 + 5 * 60_000,
    });
  });

  it('drops a session that does not advance within its own day', () => {
    const stuck = schedule({
      mon: [{ start: '01:00', end: '01:00' }],
      tue: [{ start: '01:00', end: '01:00' }],
      wed: [{ start: '01:00', end: '23:59' }, { start: '02:00', end: '02:00' }],
      thu: [{ start: '01:00', end: '23:59' }],
      fri: [{ start: '01:00', end: '23:59' }],
    });

    const window = computeNextRestWindow(stuck, WED_2 + 21 * 3600_000 + 30 * 60_000);

    // The garbage row is ignored; Wednesday's real block still governs the gap.
    expect(window).toEqual({
      restStart: WED_2 + 20 * 3600_000 + 59 * 60_000,
      restEnd: WED_2 + 22 * 3600_000,
    });
  });

  it('treats absent day keys as closed rather than throwing', () => {
    const partial = { timeZoneOffset: '+03:00', wed: [{ start: '01:00', end: '23:59' }] };
    const window = computeNextRestWindow(partial as CanonicalSymbolSessions, WED_2 + 12 * 3600_000);

    // Only Wednesday has sessions, so the market stays shut from Wed 20:59Z
    // until the following Wednesday opens at 01:00 local (Tue 22:00Z) — a
    // week-long rest, which is what a schedule with six empty days means.
    expect(window).toEqual({
      restStart: WED_2 + 20 * HOUR + 59 * MIN,
      restEnd: WED_2 + 6 * DAY + 22 * HOUR,
    });
  });

  it('returns null when every row is unusable', () => {
    const junk = schedule({
      mon: [{ start: 'noon', end: 'midnight' }],
      tue: [{ start: '23:59', end: '01:00' }],
    });
    expect(computeNextRestWindow(junk, WED_2 + 12 * 3600_000)).toBeNull();
  });
});

describe('computeNextRestWindow — determinism', () => {
  it('is pure and repeatable for the same now', () => {
    const now = UTC(2026, 8, 4, 21, 30);
    expect(computeNextRestWindow(XAUUSD, now)).toEqual(computeNextRestWindow(XAUUSD, now));
  });

  it('does not mutate the payload it is given', () => {
    const before = JSON.stringify(XAUUSD);
    computeNextRestWindow(XAUUSD, WED_2 + 12 * 3600_000);
    expect(JSON.stringify(XAUUSD)).toBe(before);
  });
});

describe('computeRestWakeTime', () => {
  const restEnd = WED_2 + 22 * 3600_000;
  const TF_5M = 300_000;

  it('never wakes earlier than the reopen plus the buffer', () => {
    for (const roll of [0, 0.0001, 0.5, 0.9999]) {
      expect(computeRestWakeTime({
        restEnd, timeframeMs: TF_5M, nowMs: restEnd - 60_000, rng: () => roll,
      })).toBeGreaterThanOrEqual(restEnd + REST_WAKE_BUFFER_MS);
    }
  });

  it('spreads a 5m fleet across at most 60s', () => {
    const wake = computeRestWakeTime({
      restEnd, timeframeMs: TF_5M, nowMs: restEnd - 60_000, rng: () => 0.9999,
    });
    expect(wake).toBeLessThan(restEnd + REST_WAKE_BUFFER_MS + MAX_REST_WAKE_JITTER_MS);
  });

  it('caps the spread below half the timeframe for short intervals', () => {
    const wake = computeRestWakeTime({
      restEnd, timeframeMs: 30_000, nowMs: restEnd - 60_000, rng: () => 0.9999,
    });
    expect(wake).toBeLessThan(restEnd + REST_WAKE_BUFFER_MS + 15_000);
  });

  it('re-rolls the offset so identical deployments do not converge on one second', () => {
    const args = { restEnd, timeframeMs: TF_5M, nowMs: restEnd - 60_000 };
    const a = computeRestWakeTime({ ...args, rng: () => 0 });
    const b = computeRestWakeTime({ ...args, rng: () => 0.5 });
    const c = computeRestWakeTime({ ...args, rng: () => 0.9 });
    expect(new Set([a, b, c]).size).toBe(3);
    // And it lands on genuinely different wall-clock seconds, not one second
    // shared by the whole symbol the way restEnd + a fixed buffer did.
    expect(new Set([a, b, c].map((t) => new Date(t).getUTCSeconds())).size).toBeGreaterThan(1);
  });

  it('uses Math.random by default and stays inside the bound', () => {
    const wake = computeRestWakeTime({ restEnd, timeframeMs: TF_5M, nowMs: restEnd - 60_000 });
    expect(wake).toBeGreaterThanOrEqual(restEnd + REST_WAKE_BUFFER_MS);
    expect(wake).toBeLessThan(restEnd + REST_WAKE_BUFFER_MS + MAX_REST_WAKE_JITTER_MS);
  });

  it('never schedules in the past when the window has already lapsed', () => {
    const nowMs = restEnd + 10 * 60_000;
    expect(computeRestWakeTime({ restEnd, timeframeMs: TF_5M, nowMs, rng: () => 0 })).toBe(nowMs);
  });

  it('collapses to the buffered reopen exactly when the jitter is disabled', () => {
    expect(computeRestWakeTime({
      restEnd, timeframeMs: TF_5M, nowMs: restEnd - 60_000, jitterMaxMs: 0,
    })).toBe(restEnd + REST_WAKE_BUFFER_MS);
  });
});

describe('sessionStatusAt', () => {
  // 2026-09-02 is a Wednesday, 09-05 a Saturday.
  const WED_2 = UTC(2026, 8, 2);
  const SAT_5 = UTC(2026, 8, 5);

  it('reports an open weekday and a closed weekend day', () => {
    const pair = { quotes: XAUUSD, tradable: null };
    expect(sessionStatusAt(pair, WED_2 + 12 * HOUR)).toBe('open');
    expect(sessionStatusAt(pair, SAT_5 + 12 * HOUR)).toBe('closed');
  });

  it('reports a 24/7 symbol open all week (the midnight artifact is filtered)', () => {
    expect(sessionStatusAt({ quotes: BTCUSD, tradable: null }, SAT_5 + 12 * HOUR)).toBe('open');
  });

  it('treats a missing pair or schedule as always open', () => {
    expect(sessionStatusAt(null, WED_2)).toBe('open');
    expect(sessionStatusAt(NO_SESSIONS, WED_2)).toBe('open');
  });

  it('prefers the tradable schedule when present', () => {
    const tradable = schedule({
      mon: [{ start: '08:00', end: '17:00' }],
      tue: [{ start: '08:00', end: '17:00' }],
      wed: [{ start: '08:00', end: '17:00' }],
      thu: [{ start: '08:00', end: '17:00' }],
      fri: [{ start: '08:00', end: '17:00' }],
    });
    const pair = { quotes: BTCUSD, tradable };
    expect(sessionStatusAt(pair, WED_2 + 12 * HOUR)).toBe('open');
    expect(sessionStatusAt(pair, SAT_5 + 12 * HOUR)).toBe('closed');
  });
});
