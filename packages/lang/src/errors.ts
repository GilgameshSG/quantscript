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
