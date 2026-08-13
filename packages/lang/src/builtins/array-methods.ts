// ── QuantScript — Array Instance Methods ────────────────────────────────────────
// JS-style array methods available on QSValue arrays.
// Extracted from interpreter.ts evalMemberAccess() to reduce its size.
//
// All higher-order methods (map, filter, reduce, etc.) receive a buildContext
// callback so user-supplied callbacks get a real ExecutionContext instead of
// the previous `undefined as any`.

import type { QSValue, ExecutionContext } from '../environment.ts';
import { qsNumber, qsBool, qsString, qsNull, toNumber, toBool, toString as qsToString, resolveValue } from '../environment.ts';

// ── Public API ──────────────────────────────────────────────────────────────────

/**
 * Resolve an array member access to a method QSValue.
 * Returns a function QSValue when `prop` matches a known array method,
 * or `null` when `prop` is not an array method (caller should fall through).
 *
 * @param arrVals The mutable array values (methods like push/splice mutate in place).
 * @param prop    The property name being accessed (e.g. "push", "map").
 * @param buildContext Callback to produce a real ExecutionContext for user callbacks.
 */
export function resolveArrayMemberAccess(
  arrVals: QSValue[],
  prop: string,
  buildContext: () => ExecutionContext,
): QSValue | null {
  // Helper: resolve a QSValue arg to its concrete value
  const rv = (v: QSValue | undefined): QSValue => v ? resolveValue(v) : qsNull();

  // ── .length property ────────────────────────────────────────────────────────
  if (prop === 'length') {
    return qsNumber(arrVals.length);
  }

  // ── Mutating methods ────────────────────────────────────────────────────────

  // .push(...items) — append items, return new length
  if (prop === 'push') {
    return {
      kind: 'function',
      fn: (args) => {
        for (const a of args) arrVals.push(rv(a));
        return qsNumber(arrVals.length);
      },
    };
  }

  // .pop() — remove and return last element
  if (prop === 'pop') {
    return {
      kind: 'function',
      fn: () => arrVals.length > 0 ? arrVals.pop()! : qsNull(),
    };
  }

  // .shift() — remove and return first element
  if (prop === 'shift') {
    return {
      kind: 'function',
      fn: () => arrVals.length > 0 ? arrVals.shift()! : qsNull(),
    };
  }

  // .unshift(...items) — insert at beginning, return new length
  if (prop === 'unshift') {
    return {
      kind: 'function',
      fn: (args) => {
        const items = args.map(a => rv(a));
        arrVals.unshift(...items);
        return qsNumber(arrVals.length);
      },
    };
  }

  // .splice(start, deleteCount, ...items) — remove/insert, return deleted
  if (prop === 'splice') {
    return {
      kind: 'function',
      fn: (args) => {
        const start = args[0] ? Math.round(toNumber(rv(args[0]))) : 0;
        const delCount = args[1] !== undefined ? Math.round(toNumber(rv(args[1]))) : arrVals.length;
        const items = args.slice(2).map(a => rv(a));
        const deleted = arrVals.splice(start, delCount, ...items);
        return { kind: 'array', values: deleted };
      },
    };
  }

  // .reverse() — reverse in place, return the array
  if (prop === 'reverse') {
    return {
      kind: 'function',
      fn: () => {
        arrVals.reverse();
        return { kind: 'array', values: arrVals };
      },
    };
  }

  // .sort(comparator?) — sort in place, default numeric ascending
  if (prop === 'sort') {
    return {
      kind: 'function',
      fn: async (args) => {
        const cmp = args[0] && args[0].kind === 'function' ? args[0] : null;
        if (cmp) {
          // User-provided comparator callback
          // We need to sort synchronously but callbacks may be async — bubble sort with await
          for (let i = 0; i < arrVals.length - 1; i++) {
            for (let j = 0; j < arrVals.length - i - 1; j++) {
              const result = cmp.fn([arrVals[j], arrVals[j + 1]], buildContext());
              const resolved = result instanceof Promise ? await result : result;
              const cmpResult = toNumber(rv(resolved));
              if (cmpResult > 0) {
                const tmp = arrVals[j]; arrVals[j] = arrVals[j + 1]; arrVals[j + 1] = tmp;
              }
            }
          }
        } else {
          // Default: numeric ascending
          arrVals.sort((a, b) => {
            const na = toNumber(rv(a)), nb = toNumber(rv(b));
            if (isNaN(na) && isNaN(nb)) return 0;
            if (isNaN(na)) return 1;
            if (isNaN(nb)) return -1;
            return na - nb;
          });
        }
        return { kind: 'array', values: arrVals };
      },
    };
  }

  // .fill(value, start?, end?) — fill range in place
  if (prop === 'fill') {
    return {
      kind: 'function',
      fn: (args) => {
        const val = rv(args[0]);
        const start = args[1] ? Math.max(0, Math.round(toNumber(rv(args[1])))) : 0;
        const end = args[2] ? Math.min(arrVals.length, Math.round(toNumber(rv(args[2])))) : arrVals.length;
        for (let i = start; i < end; i++) arrVals[i] = val;
        return { kind: 'array', values: arrVals };
      },
    };
  }

  // ── Pure / query methods ────────────────────────────────────────────────────

  // .includes(value) — equality check
  if (prop === 'includes') {
    return {
      kind: 'function',
      fn: (args) => {
        const target = rv(args[0]);
        for (const item of arrVals) {
          const ri = rv(item);
          if (qsValueEquals(ri, target)) return qsBool(true);
        }
        return qsBool(false);
      },
    };
  }

  // .indexOf(value) — first index of value, or -1
  if (prop === 'indexOf') {
    return {
      kind: 'function',
      fn: (args) => {
        const target = rv(args[0]);
        for (let i = 0; i < arrVals.length; i++) {
          const ri = rv(arrVals[i]);
          if (qsValueEquals(ri, target)) return qsNumber(i);
        }
        return qsNumber(-1);
      },
    };
  }

  // .lastIndexOf(value) — last index of value, or -1
  if (prop === 'lastIndexOf') {
    return {
      kind: 'function',
      fn: (args) => {
        const target = rv(args[0]);
        for (let i = arrVals.length - 1; i >= 0; i--) {
          const ri = rv(arrVals[i]);
          if (qsValueEquals(ri, target)) return qsNumber(i);
        }
        return qsNumber(-1);
      },
    };
  }

  // .slice(start?, end?) — shallow copy of range
  if (prop === 'slice') {
    return {
      kind: 'function',
      fn: (args) => {
        const start = args[0] ? Math.round(toNumber(rv(args[0]))) : 0;
        const end = args[1] ? Math.round(toNumber(rv(args[1]))) : arrVals.length;
        return { kind: 'array', values: arrVals.slice(start, end) };
      },
    };
  }

  // .concat(...arrays) — concatenate arrays
  if (prop === 'concat') {
    return {
      kind: 'function',
      fn: (args) => {
        const result = [...arrVals];
        for (const a of args) {
          const v = rv(a);
          if (v.kind === 'array') result.push(...v.values);
          else result.push(v);
        }
        return { kind: 'array', values: result };
      },
    };
  }

  // .join(separator?) — join to string
  if (prop === 'join') {
    return {
      kind: 'function',
      fn: (args) => {
        const sep = args[0] ? qsToString(rv(args[0])) : ',';
        return qsString(arrVals.map(v => qsToString(rv(v))).join(sep));
      },
    };
  }

  // .toString() — array to string
  if (prop === 'toString') {
    return {
      kind: 'function',
      fn: () => qsString(arrVals.map(v => qsToString(rv(v))).join(',')),
    };
  }

  // .flat(depth?) — flatten nested arrays
  if (prop === 'flat') {
    return {
      kind: 'function',
      fn: (args) => {
        const depth = args[0] ? Math.round(toNumber(rv(args[0]))) : 1;
        const flatten = (vals: QSValue[], d: number): QSValue[] => {
          if (d <= 0) return [...vals];
          const result: QSValue[] = [];
          for (const v of vals) {
            const r = rv(v);
            if (r.kind === 'array') result.push(...flatten(r.values, d - 1));
            else result.push(r);
          }
          return result;
        };
        return { kind: 'array', values: flatten(arrVals, depth) };
      },
    };
  }

  // ── Higher-order methods (async-aware) ──────────────────────────────────────

  // .map(callback) — callback(element, index)
  if (prop === 'map') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return { kind: 'array', values: [] };
        const ctx = buildContext();
        const result: QSValue[] = [];
        for (let i = 0; i < arrVals.length; i++) {
          const mapped = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = mapped instanceof Promise ? await mapped : mapped;
          result.push(resolved ?? qsNull());
        }
        return { kind: 'array', values: result };
      },
    };
  }

  // .filter(callback) — callback(element, index)
  if (prop === 'filter') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return { kind: 'array', values: [] };
        const ctx = buildContext();
        const result: QSValue[] = [];
        for (let i = 0; i < arrVals.length; i++) {
          const keep = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = keep instanceof Promise ? await keep : keep;
          if (toBool(rv(resolved))) result.push(arrVals[i]);
        }
        return { kind: 'array', values: result };
      },
    };
  }

  // .reduce(callback, initial) — callback(accumulator, element, index)
  if (prop === 'reduce') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        let acc = args[1] ?? qsNumber(0);
        if (!callback || callback.kind !== 'function') return rv(acc);
        const ctx = buildContext();
        for (let i = 0; i < arrVals.length; i++) {
          const result = callback.fn([acc, arrVals[i], qsNumber(i)], ctx);
          acc = (result instanceof Promise ? await result : result) ?? acc;
        }
        return acc;
      },
    };
  }

  // .forEach(callback) — callback(element, index), returns null
  if (prop === 'forEach') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return qsNull();
        const ctx = buildContext();
        for (let i = 0; i < arrVals.length; i++) {
          const result = callback.fn([arrVals[i], qsNumber(i)], ctx);
          if (result instanceof Promise) await result;
        }
        return qsNull();
      },
    };
  }

  // .find(callback) — callback(element, index), returns element or null
  if (prop === 'find') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return qsNull();
        const ctx = buildContext();
        for (let i = 0; i < arrVals.length; i++) {
          const match = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = match instanceof Promise ? await match : match;
          if (toBool(rv(resolved))) return arrVals[i];
        }
        return qsNull();
      },
    };
  }

  // .findIndex(callback) — callback(element, index), returns index or -1
  if (prop === 'findIndex') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return qsNumber(-1);
        const ctx = buildContext();
        for (let i = 0; i < arrVals.length; i++) {
          const match = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = match instanceof Promise ? await match : match;
          if (toBool(rv(resolved))) return qsNumber(i);
        }
        return qsNumber(-1);
      },
    };
  }

  // .every(callback) — callback(element, index)
  if (prop === 'every') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return qsBool(false);
        const ctx = buildContext();
        for (let i = 0; i < arrVals.length; i++) {
          const result = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = result instanceof Promise ? await result : result;
          if (!toBool(rv(resolved))) return qsBool(false);
        }
        return qsBool(true);
      },
    };
  }

  // .some(callback) — callback(element, index)
  if (prop === 'some') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return qsBool(false);
        const ctx = buildContext();
        for (let i = 0; i < arrVals.length; i++) {
          const result = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = result instanceof Promise ? await result : result;
          if (toBool(rv(resolved))) return qsBool(true);
        }
        return qsBool(false);
      },
    };
  }

  // .flatMap(callback) — map then flatten one level
  if (prop === 'flatMap') {
    return {
      kind: 'function',
      fn: async (args) => {
        const callback = args[0];
        if (!callback || callback.kind !== 'function') return { kind: 'array', values: [] };
        const ctx = buildContext();
        const result: QSValue[] = [];
        for (let i = 0; i < arrVals.length; i++) {
          const mapped = callback.fn([arrVals[i], qsNumber(i)], ctx);
          const resolved = mapped instanceof Promise ? await mapped : mapped;
          const r = rv(resolved ?? qsNull());
          if (r.kind === 'array') result.push(...r.values);
          else result.push(r);
        }
        return { kind: 'array', values: result };
      },
    };
  }

  // Not a recognized array method — caller should fall through
  return null;
}

// ── Internal Helpers ──────────────────────────────────────────────────────────────

/**
 * Compare two resolved QSValues for equality (used by includes/indexOf/lastIndexOf).
 * Compares kind + primitive value. Objects/arrays/functions compare by reference.
 */
function qsValueEquals(a: QSValue, b: QSValue): boolean {
  if (a.kind !== b.kind) return false;
  if ('value' in a && 'value' in b) {
    return (a as { value: unknown }).value === (b as { value: unknown }).value;
  }
  return false;
}
