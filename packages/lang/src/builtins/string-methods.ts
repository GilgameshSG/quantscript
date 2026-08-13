// ── QuantScript — String Instance Methods ────────────────────────────────────────
// JS-style string methods available on QSValue strings.
// Extracted from interpreter.ts evalMemberAccess() to reduce its size.
//
// All string methods are synchronous and have no external dependencies.

import type { QSValue } from '../environment.ts';
import { qsNumber, qsBool, qsString, qsNull, toNumber, toString as qsToString, resolveValue } from '../environment.ts';

// ── Public API ──────────────────────────────────────────────────────────────────

/**
 * Resolve a string member access to a method QSValue.
 * Returns a function QSValue when `prop` matches a known string method,
 * or `null` when `prop` is not a string method (caller should fall through).
 *
 * @param strVal The string value being accessed.
 * @param prop   The property name being accessed (e.g. "includes", "toUpperCase").
 */
export function resolveStringMemberAccess(
  strVal: string,
  prop: string,
): QSValue | null {
  // Helper: extract string arg from a method's args array
  const strArg = (a: QSValue[], i: number): string => a[i] ? qsToString(resolveValue(a[i])) : '';
  // Helper: extract number arg from a method's args array
  const numArg = (a: QSValue[], i: number, fallback = 0): number => a[i] ? toNumber(resolveValue(a[i])) : fallback;

  // ── .length property (not a method) ─────────────────────────────────────────
  if (prop === 'length') return qsNumber(strVal.length);

  // ── Query methods ───────────────────────────────────────────────────────────

  if (prop === 'includes') {
    return { kind: 'function', fn: (args) => qsBool(strVal.includes(strArg(args, 0))) };
  }
  if (prop === 'startsWith') {
    return { kind: 'function', fn: (args) => qsBool(strVal.startsWith(strArg(args, 0))) };
  }
  if (prop === 'endsWith') {
    return { kind: 'function', fn: (args) => qsBool(strVal.endsWith(strArg(args, 0))) };
  }
  if (prop === 'indexOf') {
    return {
      kind: 'function',
      fn: (args) => {
        const sub = strArg(args, 0);
        const from = args[1] ? Math.max(0, Math.round(numArg(args, 1))) : undefined;
        const idx = from !== undefined ? strVal.indexOf(sub, from) : strVal.indexOf(sub);
        return idx >= 0 ? qsNumber(idx) : qsNull();
      },
    };
  }
  if (prop === 'charAt') {
    return { kind: 'function', fn: (args) => qsString(strVal.charAt(Math.round(numArg(args, 0)))) };
  }
  if (prop === 'match') {
    return {
      kind: 'function',
      fn: (args) => {
        try { return qsBool(new RegExp(strArg(args, 0)).test(strVal)); }
        catch { return qsBool(false); }
      },
    };
  }

  // ── Transform methods ───────────────────────────────────────────────────────

  if (prop === 'toUpperCase') {
    return { kind: 'function', fn: () => qsString(strVal.toUpperCase()) };
  }
  if (prop === 'toLowerCase') {
    return { kind: 'function', fn: () => qsString(strVal.toLowerCase()) };
  }
  if (prop === 'trim') {
    return { kind: 'function', fn: () => qsString(strVal.trim()) };
  }
  if (prop === 'replace') {
    return {
      kind: 'function',
      fn: (args) => {
        const oldStr = strArg(args, 0);
        const newStr = strArg(args, 1);
        if (!oldStr) return qsString(strVal);
        const idx = strVal.indexOf(oldStr);
        if (idx < 0) return qsString(strVal);
        return qsString(strVal.substring(0, idx) + newStr + strVal.substring(idx + oldStr.length));
      },
    };
  }
  if (prop === 'replaceAll') {
    return {
      kind: 'function',
      fn: (args) => {
        const oldStr = strArg(args, 0);
        const newStr = strArg(args, 1);
        if (!oldStr) return qsString(strVal);
        return qsString(strVal.split(oldStr).join(newStr));
      },
    };
  }
  if (prop === 'substring' || prop === 'slice') {
    return {
      kind: 'function',
      fn: (args) => {
        const begin = Math.max(0, Math.round(numArg(args, 0)));
        const end = args[1] ? Math.round(numArg(args, 1)) : undefined;
        return qsString(end !== undefined ? strVal.substring(begin, end) : strVal.substring(begin));
      },
    };
  }
  if (prop === 'repeat') {
    return { kind: 'function', fn: (args) => qsString(strVal.repeat(Math.max(0, Math.round(numArg(args, 0))))) };
  }
  if (prop === 'padStart') {
    return {
      kind: 'function',
      fn: (args) => {
        const len = Math.max(0, Math.round(numArg(args, 0)));
        const pad = args[1] ? strArg(args, 1) : ' ';
        return qsString(strVal.padStart(len, pad));
      },
    };
  }
  if (prop === 'padEnd') {
    return {
      kind: 'function',
      fn: (args) => {
        const len = Math.max(0, Math.round(numArg(args, 0)));
        const pad = args[1] ? strArg(args, 1) : ' ';
        return qsString(strVal.padEnd(len, pad));
      },
    };
  }
  if (prop === 'reverse') {
    return { kind: 'function', fn: () => qsString(strVal.split('').reverse().join('')) };
  }

  // ── Split ───────────────────────────────────────────────────────────────────

  if (prop === 'split') {
    return {
      kind: 'function',
      fn: (args) => {
        const sep = strArg(args, 0);
        const parts = sep ? strVal.split(sep) : strVal.split('');
        return { kind: 'array' as const, values: parts.map(p => qsString(p)) };
      },
    };
  }

  // ── Format (convenience) ────────────────────────────────────────────────────

  if (prop === 'format') {
    return {
      kind: 'function',
      fn: (args) => {
        let fmt = strVal;
        // Replace {0}, {1}, ... placeholders
        for (let i = 0; i < args.length; i++) {
          const replacement = args[i] ? qsToString(resolveValue(args[i])) : 'null';
          fmt = fmt.replace(new RegExp(`\\{${i}\\}`, 'g'), replacement);
        }
        // Support %s placeholders (sequential)
        let argIdx = 0;
        fmt = fmt.replace(/%s/g, () => {
          if (argIdx < args.length) {
            const val = args[argIdx] ? qsToString(resolveValue(args[argIdx])) : 'null';
            argIdx++;
            return val;
          }
          return '%s';
        });
        fmt = fmt.replace(/%d/g, () => {
          if (argIdx < args.length) {
            const val = args[argIdx] ? String(Math.round(toNumber(resolveValue(args[argIdx])))) : '0';
            argIdx++;
            return val;
          }
          return '%d';
        });
        fmt = fmt.replace(/%f/g, () => {
          if (argIdx < args.length) {
            const val = args[argIdx] ? String(toNumber(resolveValue(args[argIdx]))) : '0';
            argIdx++;
            return val;
          }
          return '%f';
        });
        return qsString(fmt);
      },
    };
  }

  // ── Conversion ──────────────────────────────────────────────────────────────

  if (prop === 'toNumber') {
    return {
      kind: 'function',
      fn: () => {
        const n = parseFloat(strVal);
        return isNaN(n) ? qsNull() : qsNumber(n);
      },
    };
  }

  // Not a recognized string method — caller should fall through
  return null;
}
