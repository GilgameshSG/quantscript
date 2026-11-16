// ── QuantScript — AST Node Types ──────────────────────────────────────────────
// All AST nodes for the QuantScript language in a single file.

// ── Script Root ──────────────────────────────────────────────────────────────

export interface ScriptRoot {
  type: 'ScriptRoot';
  candlesDecls: CandlesDeclaration[];
  ticksDecls: TicksDeclaration[];
  brokerDecls: BrokerDeclaration[];
  riskDecls: RiskDeclaration[];
  modeDecl: ModeDeclaration | null;
  dataLoadCalls: DataLoadCall[];
  dataRequestCalls: DataRequestCall[];
  body: Statement[];
}

export type CandlesDeclaration = { type: 'CandlesDeclaration'; args: CallArg[] };
export type TicksDeclaration = { type: 'TicksDeclaration'; args: CallArg[] };
export type BrokerDeclaration = { type: 'BrokerDeclaration'; args: CallArg[] };
export type RiskDeclaration = { type: 'RiskDeclaration'; args: CallArg[] };

/**
 * Extracted data.loadCandles() call from a variable declaration.
 * Represents a secondary OHLCV dataset request.
 *
 * Example: var vix = data.loadCandles({ adapter: "demotrader.net", symbol: "VIX", resolution_type: "1h" });
 */
export interface DataLoadCall {
  type: 'DataLoadCall';
  /** Variable name the result is assigned to (e.g. "vix"). */
  varName: string;
  /** Data provider/adapter ID (from the `adapter` field). */
  provider: string;
  /** Instrument symbol (from the `symbol` field, e.g. "VIX"). */
  symbol: string;
  /** Timeframe string (from the `resolution_type` field, e.g. "1h"). */
  timeframe: string;
  /** CSV file path (from the `file` field, adapter: "csv" only). Relative to the script directory. */
  file?: string;
  /** Optional bar count limit. */
  bars?: number;
  /** Optional start timestamp. */
  from?: number;
  /** Optional end timestamp. */
  to?: number;
  /** Optional callback expression for expression evaluation on native secondary bars. */
  callbackExpr?: Expr;
  /** Optional fill mode: "ffill" (default) or "none" (arrival bars only). */
  fill?: string;
  /** Optional staleness cap: max primary bars to carry a value past its arrival bar (ffill only). */
  fillLimit?: number;
  /** Optional lookahead opt-in: expose forming-bar values (legacy open-stamp matching). */
  lookahead?: boolean;
  /** @deprecated Use `fill` instead. "on" maps to fill: "none". */
  gaps?: string;
}

/**
 * Extracted data.request() call from a variable declaration.
 * Represents one read of a derived, non-OHLCV dataset per execution cycle.
 *
 * A script names a *dataset* and an *instrument* — never a URL, a header or a
 * column — so the request can be resolved by the host before the bar loop runs.
 *
 * Example: var cv = data.request({ dataset: "signals", symbol: "ETHUSD", fields: ["regime"] });
 */
export interface DataRequestCall {
  type: 'DataRequestCall';
  /** Variable name the result is bound to (e.g. "cv"). */
  varName: string;
  /** Dataset id (from `dataset`) — the route family the host is allowed to serve. */
  dataset: string;
  /** Broker instrument symbol (from `symbol`); the server translates it to the provider asset. */
  symbol: string;
  /** Field projection (from `fields`). Undefined = the server's default projection. */
  fields?: string[];
  /** Interval label (from `interval`). Does not change what `latest` returns. */
  interval?: string;
  /** Server-side stale-fallback window in seconds (from `allow_stale`). */
  allowStale?: number;
  /** Client-side freshness guard in seconds (from `max_age`). */
  maxAge?: number;
  /** Field names that must not resolve to null (from `required`). */
  required?: string[];
}

// ── Statements ───────────────────────────────────────────────────────────────

export type Statement =
  | VariableDeclaration
  | MultiDeclaration
  | DestructuringDeclaration
  | Assignment
  | CompoundAssignment
  | FunctionDeclaration
  | IfStatement
  | SwitchStatement
  | ForStatement
  | ForOfStatement
  | WhileStatement
  | ReturnStatement
  | BreakStatement
  | ContinueStatement
  | ExpressionStatement;

export interface VariableDeclaration {
  type: 'VariableDeclaration';
  kind: 'const' | 'let' | 'var';
  name: string;
  initializer: Expr;
}

/** Comma-separated declarations: `let a = 1, b = 2, c = 3;` */
export interface MultiDeclaration {
  type: 'MultiDeclaration';
  kind: 'const' | 'let' | 'var';
  declarations: Array<{ name: string; initializer: Expr }>;
}

export interface DestructuringDeclaration {
  type: 'DestructuringDeclaration';
  kind: 'const' | 'let' | 'var';
  names: string[];
  initializer: Expr;
}

export interface Assignment {
  type: 'Assignment';
  target: Expr;
  value: Expr;
}

export interface CompoundAssignment {
  type: 'CompoundAssignment';
  target: Expr;
  operator: '+=' | '-=' | '*=' | '/=';
  value: Expr;
}

export interface FunctionDeclaration {
  type: 'FunctionDeclaration';
  name: string;
  params: Parameter[];
  body: Statement[] | Expr;
  isMethod: boolean;
  exported: boolean;
}

export interface Parameter {
  name: string;
  explicitType?: string;
  default?: Expr;
}

export interface IfStatement {
  type: 'IfStatement';
  condition: Expr;
  consequent: Statement[];
  alternate?: Statement[] | IfStatement;
}

export interface SwitchCase {
  test: Expr | null; // null = default case
  consequent: Statement[];
}

export interface SwitchStatement {
  type: 'SwitchStatement';
  discriminant: Expr;
  cases: SwitchCase[];
}

/** C-style for loop: for (init; condition; update) { body } */
export interface ForStatement {
  type: 'ForStatement';
  init: Statement | null;
  condition: Expr | null;
  update: Expr | null;
  body: Statement[];
}

/** for...of loop: for (const x of expr) { body } */
export interface ForOfStatement {
  type: 'ForOfStatement';
  variable: string;
  iterable: Expr;
  body: Statement[];
}

export interface WhileStatement {
  type: 'WhileStatement';
  condition: Expr;
  body: Statement[];
}

export interface ReturnStatement {
  type: 'ReturnStatement';
  value?: Expr;
}

/** Mode declaration: mode({ type: "backtest" }); */
export interface ModeDeclaration {
  type: 'ModeDeclaration';
  args: CallArg[];
}

export interface BreakStatement {
  type: 'BreakStatement';
}

export interface ContinueStatement {
  type: 'ContinueStatement';
}

export interface ExpressionStatement {
  type: 'ExpressionStatement';
  expression: Expr;
}

// ── Expressions ──────────────────────────────────────────────────────────────

export type Expr =
  | LiteralExpr
  | IdentifierExpr
  | BinaryExpr
  | UnaryExpr
  | UpdateExpr
  | TernaryExpr
  | HistoricalRefExpr
  | MemberAccessExpr
  | FunctionCallExpr
  | ArrayLiteralExpr
  | ObjectLiteral
  | ArrowFunctionExpr
  | NullishCoalesceExpr
  | OptionalChainExpr
  | TemplateLiteralExpr;

export interface LiteralExpr {
  type: 'Literal';
  value: number | string | boolean | null;
  literalType: 'int' | 'float' | 'string' | 'bool' | 'null';
}

export interface IdentifierExpr {
  type: 'Identifier';
  name: string;
}

export interface BinaryExpr {
  type: 'BinaryExpr';
  operator: string;
  left: Expr;
  right: Expr;
}

export interface UnaryExpr {
  type: 'UnaryExpr';
  operator: string;
  operand: Expr;
}

export interface UpdateExpr {
  type: 'UpdateExpr';
  operator: '++' | '--';
  operand: Expr;
  prefix: boolean;
}

export interface TernaryExpr {
  type: 'TernaryExpr';
  condition: Expr;
  consequent: Expr;
  alternate: Expr;
}

export interface MemberAccessExpr {
  type: 'MemberAccess';
  object: Expr;
  property: string;
}

export interface FunctionCallExpr {
  type: 'FunctionCall';
  callee: Expr;
  args: CallArg[];
}

export type CallArg =
  | { type: 'PositionalArg'; value: Expr }
  | { type: 'NamedArg'; name: string; value: Expr };

export interface ArrayLiteralExpr {
  type: 'ArrayLiteral';
  elements: Expr[];
}

export interface ObjectLiteral {
  type: 'ObjectLiteral';
  properties: Array<{ key: string; value: Expr }>;
}

export interface ArrowFunctionExpr {
  type: 'ArrowFunction';
  params: Parameter[];
  body: Expr | Statement[];
}

/** Historical reference: `close[1]`, `high[3]`, etc. */
export interface HistoricalRefExpr {
  type: 'HistoricalRef';
  operand: Expr;
  offset: Expr;
}

/** Nullish coalescing: a ?? b */
export interface NullishCoalesceExpr {
  type: 'NullishCoalesce';
  left: Expr;
  right: Expr;
}

/** Optional chaining: obj?.prop */
export interface OptionalChainExpr {
  type: 'OptionalChain';
  object: Expr;
  property: string;
}

/** Template literal: `hello ${name}` */
export interface TemplateLiteralExpr {
  type: 'TemplateLiteral';
  parts: (string | Expr)[];
}
