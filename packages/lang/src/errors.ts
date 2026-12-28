// ── QuantScript — Error Types ─────────────────────────────────────────────────

export class QuantScriptParseError extends Error {
  line?: number;
  column?: number;
  constructor(message: string, line?: number, column?: number) {
    super(message);
    this.name = 'QuantScriptParseError';
    this.line = line;
    this.column = column;
  }
}

export class QuantScriptRuntimeError extends Error {
  frameIndex?: number;
  constructor(message: string, frameIndex?: number) {
    super(message);
    this.name = 'QuantScriptRuntimeError';
    this.frameIndex = frameIndex;
  }
}

/**
 * A runtime error that must halt the whole run rather than be logged and
 * stepped over. Thrown when the engine cannot establish the state a decision
 * depends on while real risk is on the line (live/forwardtest) — see the
 * Fail-Closed Principle in docs/quantscript_design_philosophy.md.
 *
 * Every catch site that would normally downgrade an error to a log line
 * (event handler isolation, builtin call wrappers, the top-level body loop)
 * re-throws this subclass instead. It is logged once at the point it is
 * raised, so those sites must not log it again.
 */
export class QuantScriptFailClosedError extends QuantScriptRuntimeError {
  constructor(message: string, frameIndex?: number) {
    super(message, frameIndex);
    this.name = 'QuantScriptFailClosedError';
  }
}

/**
 * A recoverable infrastructure failure — the broker/gateway/data source could
 * not be reached this cycle (e.g. a gateway process restart, a transient HTTP
 * 5xx, or a dropped connection). Unlike a plain runtime error it is NOT a
 * strategy-logic bug, and unlike a fail-closed error it must NOT halt the
 * deployment.
 *
 * It is deliberately excluded from the builtin-call null-masking in the
 * evaluator and from event-handler isolation, so it propagates all the way to
 * the host, which retries the cycle on backoff rather than treating it as a
 * fatal error. The key safety property: a failed introspection read surfaces
 * as a retryable error instead of being laundered into `null`, which would
 * otherwise trigger a misleading "method on null" fail-closed halt downstream.
 */
/**
 * A call to a name that has no builtin, namespace member, or declared function.
 * Unlike a call on a null value (which stays a recoverable warning in backtest
 * and indicator modes), this is always a bug: the call can never do anything,
 * so execution stops instead of silently continuing with a null result.
 */
export class QuantScriptUnknownFunctionError extends QuantScriptRuntimeError {
  constructor(message: string, frameIndex?: number) {
    super(message, frameIndex);
    this.name = 'QuantScriptUnknownFunctionError';
  }
}

/**
 * Reading a name that was never declared, mirroring JavaScript's ReferenceError.
 * A declared variable may hold null — that is a value, not a missing name — so
 * this only fires when the identifier is absent from every enclosing scope.
 */
export class QuantScriptUnknownVariableError extends QuantScriptRuntimeError {
  constructor(message: string, frameIndex?: number) {
    super(message, frameIndex);
    this.name = 'QuantScriptUnknownVariableError';
  }
}

/**
 * A tradable symbol that is neither in the canonical symbol catalog nor declared
 * by the script (candles({ instruments: ... })). Fail-closed: the run stops
 * rather than trade generic contract mechanics for an instrument nobody
 * defined. Raised at the run boundary, logged once there.
 */
export class QuantScriptUnknownSymbolError extends QuantScriptFailClosedError {
  constructor(message: string, frameIndex?: number) {
    super(message, frameIndex);
    this.name = 'QuantScriptUnknownSymbolError';
  }
}

export class QuantScriptTransientError extends QuantScriptRuntimeError {
  constructor(message: string, frameIndex?: number) {
    super(message, frameIndex);
    this.name = 'QuantScriptTransientError';
  }
}

export class QuantScriptAbortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuantScriptAbortError';
  }
}

// ── Control Flow Signals (internal, not real errors) ─────────────────────────

export class BreakSignal {
  readonly _brand = 'break' as const;
}

export class ContinueSignal {
  readonly _brand = 'continue' as const;
}

export class ReturnSignal {
  readonly _brand = 'return' as const;
  constructor(public value: import('./environment.ts').QSValue) {}
}

export class ExitSignal {
  readonly _brand = 'exit' as const;
  constructor(public reason?: string) {}
}
