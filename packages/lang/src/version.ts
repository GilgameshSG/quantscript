// ── QuantScript — Version Information ────────────────────────────────────────
// Single source of truth for language and implementation versioning.
//
// LANGUAGE_SPEC_VERSION tracks the language syntax/semantics contract.
// COMPILER_VERSION tracks the implementation (interpreter, bug fixes, perf).
// These can diverge independently as the project matures.

/** Language specification version — defines the syntax and semantics contract. */
export const LANGUAGE_SPEC_VERSION = "0.1.0";

/** Compiler/interpreter implementation version. */
export const COMPILER_VERSION = "0.2.0";

/** Human-readable version string for CLI and logging. */
export const VERSION_STRING = `QuantScript ${COMPILER_VERSION} (spec: ${LANGUAGE_SPEC_VERSION})`;
