// ── QuantScript — Statement Execution & Expression Evaluation ─────────────────
// Extracted from interpreter.ts. Contains all statement execution methods
// (execStatement, execVarDecl, execFor, etc.) and expression evaluation methods
// (evalExpr, evalBinary, evalMemberAccess, etc.).
//
// These are in a single module because they are mutually recursive:
//   - evalArrowFunction / execFuncDecl call execStatement
//   - Every statement method calls evalExpr
//
// The class receives external dependencies via the EvalDeps interface to avoid
// circular imports with the interpreter.

import type * as AST from './ast.ts';
import { Series, shiftedSeries } from './series.ts';
import {
  Environment, type QSValue, type QSCallable, type ExecutionContext,
  qsNumber, qsBool, qsString, qsNull,
  toNumber, toBool, toString as qsToString, isNull, resolveValue,
} from './environment.ts';
import { QuantScriptAbortError, QuantScriptFailClosedError, QuantScriptUnknownFunctionError, QuantScriptUnknownVariableError, QuantScriptTransientError, QuantScriptTradeOutcomeUnknownError, BreakSignal, ContinueSignal, ReturnSignal, ExitSignal } from './errors.ts';
import { LogLevel, type LogTag } from './logger.ts';
import { resolveArrayMemberAccess, resolveStringMemberAccess } from './builtins/index.ts';
import { RuntimeContext } from './runtime-context.ts';
import type { Candle } from './types.ts';
import { DataFrame, FrameProxy } from './dataframe.ts';

// ── Dependencies Interface ──────────────────────────────────────────────────────

export interface EvalDeps {
  buildContext: (frameIndex?: number) => ExecutionContext;
  isAborted: () => boolean;
  logFn: (message: string, level: LogLevel, tag?: LogTag) => void;
  runtimeCtx: RuntimeContext;
  globalEnv: Environment;
  currentBars: Candle[];
  advanceFrameState: (df: DataFrame, i: number, env: Environment) => void;
  /**
   * Current execution mode. Read lazily — the interpreter resolves the mode from
   * the mode() declaration at execute() time, long after the evaluator is built.
   */
  getMode: () => 'indicator' | 'backtest' | 'forwardtest' | 'live';
}

/**
 * Modes in which a call target that is not a function halts the run instead of
 * logging a warning and returning null. Real money is at stake in these modes,
 * and a call on null means the strategy's own state model is already broken —
 * see the Fail-Closed Principle in docs/quantscript_design_philosophy.md.
 */
const FAIL_CLOSED_MODES = new Set<string>(['live', 'forwardtest']);

/**
 * Attach the shifted series view to a historical-access result (issue #86).
 * `close[1]` is a value whose own [k] lookback must reach `close[k + 1]`.
 * Returns a copy so the QSValue stored inside the source series is never
 * mutated, and leaves results that already carry a series untouched.
 */
function withHistoricalSeries(
  result: QSValue,
  series: Series<QSValue> | undefined,
  offset: number,
): QSValue {
  if (!series) return result;
  if (result.kind !== 'number' && result.kind !== 'boolean') return result;
  if (result.series) return result;
  return { ...result, series: shiftedSeries(series, offset) };
}

// ── StatementExprEvaluator ──────────────────────────────────────────────────────

export class StatementExprEvaluator {
  private deps: EvalDeps;
  // Context of the function/callback currently executing. Lets nested builtin
  // calls inherit a caller-supplied frame (e.g. a secondary-feed callback's
  // bar index) instead of rebuilding from runtimeCtx.currentFrameIndex.
  private activeContext: ExecutionContext | null = null;

  constructor(deps: EvalDeps) {
    this.deps = deps;
  }

  private currentContext(): ExecutionContext {
    return this.activeContext ?? this.deps.buildContext();
  }

  private async withCallContext<T>(ctx: ExecutionContext | undefined, body: () => Promise<T>): Promise<T> {
    const prev = this.activeContext;
    if (ctx) this.activeContext = ctx;
    try {
      return await body();
    } finally {
      this.activeContext = prev;
    }
  }

  // ── Statement Execution ──────────────────────────────────────────────────

  async execStatement(stmt: AST.Statement, env: Environment): Promise<void> {
    switch (stmt.type) {
      case 'VariableDeclaration':
        await this.execVarDecl(stmt, env);
        break;
      case 'MultiDeclaration':
        for (const decl of stmt.declarations) {
          await this.execVarDecl({ type: 'VariableDeclaration', kind: stmt.kind, name: decl.name, initializer: decl.initializer }, env);
        }
        break;
      case 'DestructuringDeclaration':
        await this.execDestructuringDecl(stmt, env);
        break;
      case 'Assignment':
        await this.execAssignment(stmt, env);
        break;
      case 'CompoundAssignment':
        await this.execCompoundAssignment(stmt, env);
        break;
      case 'ExpressionStatement':
        await this.evalExpr(stmt.expression, env);
        break;
      case 'IfStatement':
        await this.execIf(stmt, env);
        break;
      case 'SwitchStatement':
        await this.execSwitch(stmt, env);
        break;
      case 'ForStatement':
        await this.execFor(stmt, env);
        break;
      case 'ForOfStatement':
        await this.execForOf(stmt, env);
        break;
      case 'WhileStatement':
        await this.execWhile(stmt, env);
        break;
      case 'FunctionDeclaration':
        this.execFuncDecl(stmt, env);
        break;
      case 'BreakStatement':
        throw new BreakSignal();
      case 'ContinueStatement':
        throw new ContinueSignal();
      case 'ReturnStatement':
        await this.execReturn(stmt, env);
        break;
    }
  }

  private async execVarDecl(stmt: AST.VariableDeclaration, env: Environment): Promise<void> {
    if (stmt.kind === 'var') {
      if (this.deps.runtimeCtx.isVarInitialized(stmt.name)) {
        if (!env.has(stmt.name)) {
          const stored = this.deps.runtimeCtx.getVarValue(stmt.name);
          if (stored !== undefined) {
            env.defineOnParent(stmt.name, stored, 'var');
          }
        }
        return;
      }
      const value = await this.evalExpr(stmt.initializer, env);
      env.defineOnParent(stmt.name, value, 'var');
      this.deps.runtimeCtx.markVarInitialized(stmt.name, value);
    } else {
      const value = await this.evalExpr(stmt.initializer, env);
      env.define(stmt.name, value, stmt.kind);
    }
  }

  private async execDestructuringDecl(stmt: AST.DestructuringDeclaration, env: Environment): Promise<void> {
    const value = await this.evalExpr(stmt.initializer, env);

    let elements: QSValue[];
    if (value.kind === 'array') {
      elements = value.values;
    } else {
      elements = [value];
    }

    for (let i = 0; i < stmt.names.length; i++) {
      const name = stmt.names[i];
      const elementValue = i < elements.length ? elements[i] : qsNull();
      if (stmt.kind === 'var') {
        if (this.deps.runtimeCtx.isVarInitialized(name)) continue;
        env.defineOnParent(name, elementValue, 'var');
        this.deps.runtimeCtx.markVarInitialized(name, elementValue);
      } else {
        env.define(name, elementValue, stmt.kind);
      }
    }
  }

  private async execAssignment(stmt: AST.Assignment, env: Environment): Promise<void> {
    const value = await this.evalExpr(stmt.value, env);
    await this.assignTarget(stmt.target, value, env);
  }

  private async execCompoundAssignment(stmt: AST.CompoundAssignment, env: Environment): Promise<void> {
    const current = await this.resolveTarget(stmt.target, env);
    const currNum = toNumber(resolveValue(current));
    const valNum = toNumber(resolveValue(await this.evalExpr(stmt.value, env)));
    let result: number;
    switch (stmt.operator) {
      case '+=': result = currNum + valNum; break;
      case '-=': result = currNum - valNum; break;
      case '*=': result = currNum * valNum; break;
      case '/=': result = valNum !== 0 ? currNum / valNum : NaN; break;
      default: result = NaN;
    }
    await this.assignTarget(stmt.target, qsNumber(result), env);
  }

  private async resolveTarget(target: AST.Expr, env: Environment): Promise<QSValue> {
    if (target.type === 'Identifier') {
      const val = env.get(target.name);
      if (val !== undefined) return val;
      this.raiseUnknownVariable(target.name);
    }
    if (target.type === 'MemberAccess') {
      const obj = await this.evalExpr(target.object, env);
      if (obj.kind === 'object') {
        return obj.fields.get(target.property) ?? qsNull();
      }
      if (obj.kind === 'array') {
        const idx = parseInt(target.property, 10);
        if (!isNaN(idx) && idx >= 0 && idx < obj.values.length) {
          return obj.values[idx];
        }
        return qsNull();
      }
      const objName = this.exprToDottedName(target);
      if (objName) {
        return env.get(objName) ?? qsNull();
      }
    }
    if (target.type === 'HistoricalRef') {
      const obj = await this.evalExpr(target.operand, env);
      if (obj.kind === 'array') {
        const idx = Math.floor(toNumber(resolveValue(await this.evalExpr(target.offset, env))));
        if (idx >= 0 && idx < obj.values.length) {
          return obj.values[idx];
        }
        return qsNull();
      }
    }
    return qsNull();
  }

  private async assignTarget(target: AST.Expr, value: QSValue, env: Environment): Promise<void> {
    if (target.type === 'Identifier') {
      env.set(target.name, value);
      if (this.deps.runtimeCtx.isVarInitialized(target.name)) {
        this.deps.runtimeCtx.syncVarAssignment(target.name, value);
      }
      return;
    }
    if (target.type === 'MemberAccess') {
      const objName = this.exprToDottedName(target);

      // state.* special handling
      if (objName?.startsWith('state.')) {
        const key = objName.slice('state.'.length);
        this.deps.runtimeCtx.setUserStateValue(key, value);
        const stateObj = this.deps.globalEnv.get('state');
        if (stateObj && stateObj.kind === 'object') {
          stateObj.fields.set(key, value);
        }
        if (!env.has(objName)) {
          this.deps.globalEnv.define(objName, value, 'let');
          return;
        }
        env.set(objName, value);
        if (this.deps.runtimeCtx.isVarInitialized(objName)) {
          this.deps.runtimeCtx.syncVarAssignment(objName, value);
        }
        return;
      }

      const obj = await this.evalExpr(target.object, env);
      if (obj.kind === 'object') {
        if (obj._dataframe) {
          this.deps.logFn(`[WARN] Cannot assign to data frame property`, LogLevel.WARN);
          return;
        }
        obj.fields.set(target.property, value);
        return;
      }
      if (obj.kind === 'array') {
        const idx = parseInt(target.property, 10);
        if (!isNaN(idx) && idx >= 0) {
          obj.values[idx] = value;
          return;
        }
      }

      if (objName) {
        env.set(objName, value);
        if (this.deps.runtimeCtx.isVarInitialized(objName)) {
          this.deps.runtimeCtx.syncVarAssignment(objName, value);
        }
        return;
      }
      this.deps.logFn(`[WARN] Member assignment not fully supported`, LogLevel.WARN);
    }
    if (target.type === 'HistoricalRef') {
      const obj = await this.evalExpr(target.operand, env);
      if (obj.kind === 'array') {
        const idx = Math.floor(toNumber(resolveValue(await this.evalExpr(target.offset, env))));
        if (idx >= 0) {
          obj.values[idx] = value;
          return;
        }
      }
    }
  }

  private exprToDottedName(expr: AST.Expr): string | null {
    if (expr.type === 'Identifier') return expr.name;
    if (expr.type === 'MemberAccess') {
      const objName = this.exprToDottedName(expr.object);
      if (objName) return `${objName}.${expr.property}`;
    }
    return null;
  }

  private async execIf(stmt: AST.IfStatement, env: Environment): Promise<void> {
    const condVal = await this.evalExpr(stmt.condition, env);
    const cond = this.strictBool(condVal);
    const scope = env.child();

    if (cond) {
      for (const s of stmt.consequent) {
        this.deps.runtimeCtx.checkStatementLimit();
        await this.execStatement(s, scope);
      }
    } else if (stmt.alternate) {
      if (Array.isArray(stmt.alternate)) {
        for (const s of stmt.alternate) {
          this.deps.runtimeCtx.checkStatementLimit();
          await this.execStatement(s, scope);
        }
      } else {
        await this.execIf(stmt.alternate, env);
      }
    }
  }

  private async execSwitch(stmt: AST.SwitchStatement, env: Environment): Promise<void> {
    const scope = env.child();
    const discriminant = resolveValue(await this.evalExpr(stmt.discriminant, scope));
    let startIndex = -1;
    let defaultIndex = -1;

    for (let i = 0; i < stmt.cases.length; i++) {
      const c = stmt.cases[i];
      if (c.test === null) {
        defaultIndex = i;
      } else if (startIndex === -1) {
        const testVal = resolveValue(await this.evalExpr(c.test, scope));
        if (this.strictEquals(discriminant, testVal)) {
          startIndex = i;
        }
      }
    }

    if (startIndex === -1) startIndex = defaultIndex;
    if (startIndex === -1) return;

    for (let i = startIndex; i < stmt.cases.length; i++) {
      try {
        for (const s of stmt.cases[i].consequent) {
          this.deps.runtimeCtx.checkStatementLimit();
          await this.execStatement(s, scope);
        }
      } catch (e) {
        if (e instanceof BreakSignal) return;
        throw e;
      }
    }
  }

  private async execFor(stmt: AST.ForStatement, env: Environment): Promise<void> {
    const scope = env.child();

    if (stmt.init) {
      await this.execStatement(stmt.init, scope);
    }

    while (true) {
      if (this.deps.isAborted()) break;
      this.deps.runtimeCtx.checkStatementLimit();

      if (stmt.condition) {
        const condVal = await this.evalExpr(stmt.condition, scope);
        if (!this.strictBool(condVal)) break;
      }

      try {
        for (const s of stmt.body) {
          this.deps.runtimeCtx.checkStatementLimit();
          await this.execStatement(s, scope);
        }
      } catch (e) {
        if (e instanceof BreakSignal) break;
        if (e instanceof ContinueSignal) { /* fall through to update */ }
        else throw e;
      }

      if (stmt.update) {
        await this.execForUpdate(stmt.update, scope);
      }
    }
  }

  private async execForUpdate(expr: AST.Expr, env: Environment): Promise<void> {
    if (expr.type === 'BinaryExpr' && typeof expr.operator === 'string' && expr.operator.startsWith('__assign_')) {
      const realOp = expr.operator.slice('__assign_'.length);
      const target = expr.left;
      const valueExpr = expr.right;
      const value = await this.evalExpr(valueExpr, env);

      if (realOp === '=') {
        await this.assignTarget(target, value, env);
      } else {
        const current = resolveValue(await this.resolveTarget(target, env));
        const currNum = toNumber(current);
        const valNum = toNumber(value);
        let result: number;
        switch (realOp) {
          case '+=': result = currNum + valNum; break;
          case '-=': result = currNum - valNum; break;
          case '*=': result = currNum * valNum; break;
          case '/=': result = valNum !== 0 ? currNum / valNum : NaN; break;
          default: result = NaN;
        }
        await this.assignTarget(target, qsNumber(result), env);
      }
    } else {
      await this.evalExpr(expr, env);
    }
  }

  private async execForOf(stmt: AST.ForOfStatement, env: Environment): Promise<void> {
    const iterableVal = await this.evalExpr(stmt.iterable, env);
    const scope = env.child();

    // Handle arrays
    if (iterableVal.kind === 'array') {
      for (const item of iterableVal.values) {
        if (this.deps.isAborted()) break;
        this.deps.runtimeCtx.checkStatementLimit();
        scope.define(stmt.variable, item, 'let');
        try {
          for (const s of stmt.body) {
            this.deps.runtimeCtx.checkStatementLimit();
            await this.execStatement(s, scope);
          }
        } catch (e) {
          if (e instanceof BreakSignal) break;
          if (e instanceof ContinueSignal) continue;
          throw e;
        }
      }
      return;
    }

    // Handle DataFrame — iterate over frames
    if (iterableVal.kind === 'object' && iterableVal._dataframe instanceof DataFrame) {
      const df = iterableVal._dataframe;
      const bars = this.deps.currentBars;

      for (let i = 0; i < df.length; i++) {
        if (this.deps.isAborted()) break;
        this.deps.runtimeCtx.checkStatementLimit();

        this.deps.runtimeCtx.currentFrameIndex = i;
        df.advanceFrame(i);

        const proxy = new FrameProxy(df, i);
        const proxyResult = proxy.toQSObject();
        const proxyObj: QSValue = proxyResult.kind === 'object' ? proxyResult : { kind: 'object', fields: new Map() };

        this.deps.advanceFrameState(df, i, env);

        scope.define(stmt.variable, proxyObj, 'let');
        try {
          for (const s of stmt.body) {
            this.deps.runtimeCtx.checkStatementLimit();
            await this.execStatement(s, scope);
          }
        } catch (e) {
          if (e instanceof BreakSignal) break;
          if (e instanceof ContinueSignal) continue;
          throw e;
        }
      }
      return;
    }

    // Handle Series iteration
    if (iterableVal.kind === 'series') {
      const series = iterableVal.ref.series;
      for (const item of series) {
        if (this.deps.isAborted()) break;
        this.deps.runtimeCtx.checkStatementLimit();
        scope.define(stmt.variable, item, 'let');
        try {
          for (const s of stmt.body) {
            this.deps.runtimeCtx.checkStatementLimit();
            await this.execStatement(s, scope);
          }
        } catch (e) {
          if (e instanceof BreakSignal) break;
          if (e instanceof ContinueSignal) continue;
          throw e;
        }
      }
      return;
    }

    this.deps.logFn(`[WARN] for...of requires an array, DataFrame, or iterable`, LogLevel.WARN);
  }

  private async execWhile(stmt: AST.WhileStatement, env: Environment): Promise<void> {
    const scope = env.child();
    while (true) {
      if (this.deps.isAborted()) break;
      this.deps.runtimeCtx.checkStatementLimit();
      const condVal = await this.evalExpr(stmt.condition, scope);
      if (!this.strictBool(condVal)) break;
      try {
        for (const s of stmt.body) {
          this.deps.runtimeCtx.checkStatementLimit();
          await this.execStatement(s, scope);
        }
      } catch (e) {
        if (e instanceof BreakSignal) break;
        if (e instanceof ContinueSignal) continue;
        throw e;
      }
    }
  }

  execFuncDecl(stmt: AST.FunctionDeclaration, env: Environment): void {
    const capturedEnv = env;
    const self = this;
    const fn: QSCallable = async (args, ctx) => {
      return self.withCallContext(ctx, async () => {
        const scope = capturedEnv.child();
        for (let i = 0; i < stmt.params.length; i++) {
          const param = stmt.params[i];
          const val = args[i] ?? (param.default ? await self.evalExpr(param.default, capturedEnv) : qsNull());
          scope.define(param.name, val, 'let');
        }
        if (Array.isArray(stmt.body)) {
          try {
            for (const s of stmt.body) {
              await self.execStatement(s, scope);
            }
          } catch (e) {
            if (e instanceof ReturnSignal) return e.value;
            throw e;
          }
          return qsNull();
        } else {
          return await self.evalExpr(stmt.body, scope);
        }
      });
    };
    env.define(stmt.name, { kind: 'function', fn }, 'const');
  }

  private async execReturn(stmt: AST.ReturnStatement, env: Environment): Promise<never> {
    const value = stmt.value ? await this.evalExpr(stmt.value, env) : qsNull();
    throw new ReturnSignal(value);
  }

  // ── Expression Evaluation ──────────────────────────────────────────────────

  async evalExpr(expr: AST.Expr, env: Environment): Promise<QSValue> {
    switch (expr.type) {
      case 'Literal':
        return this.evalLiteral(expr);
      case 'Identifier':
        return this.resolveIdentifier(expr.name, env);
      case 'BinaryExpr':
        return this.evalBinary(expr, env);
      case 'UnaryExpr':
        return this.evalUnary(expr, env);
      case 'UpdateExpr':
        return await this.evalUpdate(expr, env);
      case 'TernaryExpr':
        return this.evalTernary(expr, env);
      case 'HistoricalRef':
        return this.evalHistoricalRef(expr, env);
      case 'MemberAccess':
        return this.evalMemberAccess(expr, env);
      case 'FunctionCall':
        return this.evalFunctionCall(expr, env);
      case 'ArrayLiteral':
        return { kind: 'array', values: await Promise.all(expr.elements.map(e => this.evalExpr(e, env))) };
      case 'ObjectLiteral':
        return this.evalObjectLiteral(expr, env);
      case 'ArrowFunction':
        return this.evalArrowFunction(expr, env);
      case 'NullishCoalesce':
        return this.evalNullishCoalesce(expr, env);
      case 'OptionalChain':
        return this.evalOptionalChain(expr, env);
      case 'TemplateLiteral':
        return this.evalTemplateLiteral(expr, env);
      default:
        return qsNull();
    }
  }

  private evalLiteral(expr: AST.LiteralExpr): QSValue {
    switch (expr.literalType) {
      case 'int':
      case 'float':
        return qsNumber(expr.value as number);
      case 'bool':
        return qsBool(expr.value as boolean);
      case 'string':
        return qsString(expr.value as string);
      case 'null':
        return qsNull();
      default:
        return qsNull();
    }
  }

  private resolveIdentifier(name: string, env: Environment): QSValue {
    const val = env.get(name);
    if (val !== undefined) return val;
    this.raiseUnknownVariable(name);
  }

  /** Mirror JavaScript's ReferenceError: an undeclared name is an error, not null. */
  private raiseUnknownVariable(name: string): never {
    const message = `ReferenceError: ${name} is not defined`;
    this.deps.logFn(message, LogLevel.ERROR);
    if (FAIL_CLOSED_MODES.has(this.deps.getMode())) {
      throw new QuantScriptFailClosedError(message, this.deps.runtimeCtx.currentFrameIndex);
    }
    this.deps.runtimeCtx.errorCount++;
    throw new QuantScriptUnknownVariableError(message, this.deps.runtimeCtx.currentFrameIndex);
  }

  /** Log at the origin and throw the halt error for a non-callable target. */
  private raiseNotAFunction(message: string): never {
    // Logged here so the diagnostic is reported exactly once, at its origin;
    // the catch sites that re-throw it deliberately stay quiet.
    this.deps.logFn(message, LogLevel.ERROR);
    if (FAIL_CLOSED_MODES.has(this.deps.getMode())) {
      throw new QuantScriptFailClosedError(message, this.deps.runtimeCtx.currentFrameIndex);
    }
    this.deps.runtimeCtx.errorCount++;
    throw new QuantScriptUnknownFunctionError(message, this.deps.runtimeCtx.currentFrameIndex);
  }

  // ── Strict Boolean ────────────────────────────────────────────────────────

  private strictBool(v: QSValue): boolean {
    if (v.kind === 'boolean') return v.value;
    if (v.kind === 'series') {
      const resolved = v.ref(0);
      if (resolved.kind === 'boolean') return resolved.value;
    }
    if (v.kind === 'null') return false;
    // JavaScript truthiness parity: objects, arrays and functions are truthy;
    // numbers are truthy unless 0 or NaN; strings are truthy unless empty.
    if (v.kind === 'object' || v.kind === 'array' || v.kind === 'function') return true;
    if (v.kind === 'number') return v.value !== 0 && !Number.isNaN(v.value);
    if (v.kind === 'string') return v.value.length > 0;
    this.deps.logFn(`[WARN] Non-boolean condition: ${v.kind}`, LogLevel.WARN);
    return false;
  }

  // ── Binary Operations ─────────────────────────────────────────────────────

  private async evalBinary(expr: AST.BinaryExpr, env: Environment): Promise<QSValue> {
    // Short-circuit for logical operators
    if (expr.operator === '&&') {
      const left = await this.evalExpr(expr.left, env);
      if (!this.strictBool(left)) return qsBool(false);
      const right = await this.evalExpr(expr.right, env);
      return qsBool(this.strictBool(right));
    }
    if (expr.operator === '||') {
      const left = await this.evalExpr(expr.left, env);
      if (this.strictBool(left)) return qsBool(true);
      const right = await this.evalExpr(expr.right, env);
      return qsBool(this.strictBool(right));
    }

    const leftRaw = await this.evalExpr(expr.left, env);
    const rightRaw = await this.evalExpr(expr.right, env);
    const left = resolveValue(leftRaw);
    const right = resolveValue(rightRaw);

    const leftSeries = (left.kind === 'number' || left.kind === 'boolean') ? left.series : undefined;
    const rightSeries = (right.kind === 'number' || right.kind === 'boolean') ? right.series : undefined;
    const hasSeries = !!(leftSeries || rightSeries);

    // String concatenation with +
    if (expr.operator === '+' && (left.kind === 'string' || right.kind === 'string')) {
      return qsString(qsToString(left) + qsToString(right));
    }

    // Strict equality
    if (expr.operator === '===' || expr.operator === '==') {
      return qsBool(this.strictEquals(left, right));
    }
    if (expr.operator === '!==' || expr.operator === '!=') {
      return qsBool(!this.strictEquals(left, right));
    }

    const l = toNumber(left);
    const r = toNumber(right);

    let result: QSValue;
    switch (expr.operator) {
      case '+': result = qsNumber(l + r); break;
      case '-': result = qsNumber(l - r); break;
      case '*': result = qsNumber(l * r); break;
      case '/': result = qsNumber(l / r); break;
      case '%': result = qsNumber(l % r); break;
      case '**': result = qsNumber(Math.pow(l, r)); break;
      case '>': result = qsBool(l > r); break;
      case '<': result = qsBool(l < r); break;
      case '>=': result = qsBool(l >= r); break;
      case '<=': result = qsBool(l <= r); break;
      default: result = qsNull(); break;
    }

    // Propagate lazy series
    if (hasSeries && (result.kind === 'number' || result.kind === 'boolean')) {
      const op = expr.operator;
      const ls = leftSeries, rs = rightSeries;
      const lConst = l, rConst = r;
      const computeAtOffset = (offset: number): QSValue => {
        const lv = ls?.get(offset);
        const rv = rs?.get(offset);
        // A series operand with no value at this offset is a gap, not the
        // current bar's value — same as unary minus, direct lookback and the
        // Math builtins (#139). A plain constant has no series, so it stays.
        if (ls && (lv === undefined || isNull(lv))) return qsNull();
        if (rs && (rv === undefined || isNull(rv))) return qsNull();
        const ln = lv ? toNumber(lv) : lConst;
        const rn = rv ? toNumber(rv) : rConst;
        switch (op) {
          case '+': return qsNumber(ln + rn);
          case '-': return qsNumber(ln - rn);
          case '*': return qsNumber(ln * rn);
          case '/': return rn !== 0 ? qsNumber(ln / rn) : qsNull();
          case '%': return rn !== 0 ? qsNumber(ln % rn) : qsNull();
          case '**': return qsNumber(Math.pow(ln, rn));
          case '>': return qsBool(ln > rn);
          case '<': return qsBool(ln < rn);
          case '>=': return qsBool(ln >= rn);
          case '<=': return qsBool(ln <= rn);
          default: return qsNull();
        }
      };
      const virtualSeries = {
        get(offset: number = 0): QSValue | undefined { return computeAtOffset(offset); },
        length: Infinity,
        currentFrame: -1,
      } as unknown as Series<QSValue>;
      result.series = virtualSeries;
    }

    return result;
  }

  /** Strict equality: no type coercion. Both must be same kind. */
  private strictEquals(a: QSValue, b: QSValue): boolean {
    if (a.kind === 'null' && b.kind === 'null') return true;
    if (a.kind === 'null' || b.kind === 'null') return false;
    if (a.kind !== b.kind) return false;
    if (a.kind === 'number' && b.kind === 'number') return a.value === b.value;
    if (a.kind === 'boolean' && b.kind === 'boolean') return a.value === b.value;
    if (a.kind === 'string' && b.kind === 'string') return a.value === b.value;
    return a === b;
  }

  // ── Unary Operations ──────────────────────────────────────────────────────

  private async evalUnary(expr: AST.UnaryExpr, env: Environment): Promise<QSValue> {
    const operand = resolveValue(await this.evalExpr(expr.operand, env));
    switch (expr.operator) {
      case '-': {
        const result = qsNumber(-toNumber(operand));
        if ((operand.kind === 'number' || operand.kind === 'boolean') && operand.series) {
          const srcSeries = operand.series;
          const virtualSeries = {
            get(offset: number = 0): QSValue | undefined {
              const v = srcSeries.get(offset);
              return v && !isNull(v) ? qsNumber(-toNumber(v)) : qsNull();
            },
            length: Infinity,
            currentFrame: -1,
          } as unknown as Series<QSValue>;
          if (result.kind === 'number') result.series = virtualSeries;
        }
        return result;
      }
      case '!': {
        // Same truthiness rule as if / && / || / ternary (strictBool).
        return qsBool(!this.strictBool(operand));
      }
      default: return qsNull();
    }
  }

  // ── Update (Increment/Decrement) ──────────────────────────────────────────

  private async evalUpdate(expr: AST.UpdateExpr, env: Environment): Promise<QSValue> {
    const current = await this.resolveTarget(expr.operand, env);
    const currVal = resolveValue(current);
    const currNum = toNumber(currVal);

    if (expr.operator === '++') {
      const newValue = qsNumber(currNum + 1);
      await this.assignTarget(expr.operand, newValue, env);
      return expr.prefix ? newValue : currVal;
    } else {
      const newValue = qsNumber(currNum - 1);
      await this.assignTarget(expr.operand, newValue, env);
      return expr.prefix ? newValue : currVal;
    }
  }

  // ── Ternary ───────────────────────────────────────────────────────────────

  private async evalTernary(expr: AST.TernaryExpr, env: Environment): Promise<QSValue> {
    const condVal = await this.evalExpr(expr.condition, env);
    return this.strictBool(condVal)
      ? await this.evalExpr(expr.consequent, env)
      : await this.evalExpr(expr.alternate, env);
  }

  // ── Historical Reference ──────────────────────────────────────────────────

  private async evalHistoricalRef(expr: AST.HistoricalRefExpr, env: Environment): Promise<QSValue> {
    const operand = await this.evalExpr(expr.operand, env);
    const offset = toNumber(resolveValue(await this.evalExpr(expr.offset, env)));

    // Negative lookbacks are not a look-forward: reject them here so every
    // historical-access shape (literal, computed, chained) behaves like an
    // out-of-range lookback and returns null (issue #115). Literal indices go
    // through MemberAccess, which already checks idx >= 0.
    if (offset < 0) return qsNull();

    if (operand.kind === 'series') {
      const result = operand.ref.get(offset) ?? qsNull();
      return withHistoricalSeries(result, operand.ref.series, offset);
    }
    if ((operand.kind === 'number' || operand.kind === 'boolean') && operand.series) {
      const series = operand.series;
      const result = series.get(offset) ?? qsNull();
      return withHistoricalSeries(result, series, offset);
    }
    if (operand.kind === 'array') {
      const idx = Math.floor(offset);
      if (idx >= 0 && idx < operand.values.length) {
        return operand.values[idx];
      }
      return qsNull();
    }
    if (offset === 0) return operand;
    return qsNull();
  }

  // ── Member Access ─────────────────────────────────────────────────────────

  private async evalMemberAccess(expr: AST.MemberAccessExpr, env: Environment): Promise<QSValue> {
    const dottedName = this.exprToDottedName(expr);
    if (dottedName) {
      const val = env.get(dottedName);
      if (val) return val;

      const offsetResult = this.resolveWithOffset(dottedName, env);
      if (offsetResult) return offsetResult;
    }

    const obj = await this.evalExpr(expr.object, env);

    // Array instance methods (delegated to builtins/array-methods.ts)
    if (obj.kind === 'array') {
      const result = resolveArrayMemberAccess(obj.values, expr.property, () => this.currentContext());
      if (result) return result;

      const idx = parseInt(expr.property, 10);
      if (!isNaN(idx) && idx >= 0 && idx < obj.values.length) {
        return obj.values[idx];
      }
    }

    // Object property access
    if (obj.kind === 'object') {
      if (obj._feedAccessor) {
        const accessor = obj._feedAccessor;
        const colSeries = accessor.getColumnSeries(expr.property);
        if (colSeries) {
          const currentVal = colSeries.get(0);
          if (currentVal && currentVal.kind === 'number') {
            return { kind: 'number', value: currentVal.value, series: colSeries };
          }
          return qsNull();
        }
        if (expr.property === 'length') {
          return qsNumber(accessor.candleSeries.candles.length);
        }
        return qsNull();
      }
      const fieldValue = obj.fields.get(expr.property);
      return fieldValue ?? qsNull();
    }

    // Series historical access: seriesVar[n]
    if (obj.kind === 'series' && /^\d+$/.test(expr.property)) {
      const offset = parseInt(expr.property, 10);
      const result = obj.ref.get(offset) ?? qsNull();
      return withHistoricalSeries(result, obj.ref.series, offset);
    }

    // Historical lookback via numeric index on number/boolean with .series
    if ((obj.kind === 'number' || obj.kind === 'boolean') && obj.series) {
      const idx = parseInt(expr.property, 10);
      if (!isNaN(idx) && idx >= 0) {
        const result = obj.series.get(idx) ?? qsNull();
        return withHistoricalSeries(result, obj.series, idx);
      }
    }

    // Number methods: .toFixed(digits)
    if (obj.kind === 'number') {
      if (expr.property === 'toFixed') {
        const numVal = obj.value;
        return {
          kind: 'function',
          fn: (args) => {
            const digits = args[0] ? toNumber(resolveValue(args[0])) : 0;
            return qsString(numVal.toFixed(Math.max(0, Math.min(20, Math.floor(digits)))));
          },
        };
      }
    }

    // String instance methods (delegated to builtins/string-methods.ts)
    if (obj.kind === 'string') {
      const result = resolveStringMemberAccess(obj.value, expr.property);
      if (result) return result;
    }

    // Number with attached series
    if ((obj.kind === 'number' || obj.kind === 'boolean') && obj.series && /^\d+$/.test(expr.property)) {
      const offset = parseInt(expr.property, 10);
      const result = obj.series.get(offset) ?? qsNull();
      return withHistoricalSeries(result, obj.series, offset);
    }

    return qsNull();
  }

  private resolveWithOffset(dottedName: string, env: Environment): QSValue | null {
    const segments = dottedName.split('.');
    if (segments.length < 2) return null;

    const numericIndices: number[] = [];
    const pathSegments: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      if (/^\d+$/.test(segments[i])) {
        numericIndices.push(i);
      } else {
        pathSegments.push(segments[i]);
      }
    }

    if (numericIndices.length !== 1 || pathSegments.length < 1) return null;

    const offset = parseInt(segments[numericIndices[0]], 10);
    const seriesName = pathSegments.join('.');
    const val = env.get(seriesName);

    if (val && val.kind === 'series') {
      const result = val.ref.get(offset) ?? qsNull();
      return withHistoricalSeries(result, val.ref.series, offset);
    }
    return null;
  }

  // ── Function Call ─────────────────────────────────────────────────────────

  private async evalFunctionCall(expr: AST.FunctionCallExpr, env: Environment): Promise<QSValue> {
    if (expr.callee.type === 'MemberAccess') {
      const dotted = this.exprToDottedName(expr.callee);
      if (dotted && env.get(dotted) === undefined && !env.has(dotted.split('.')[0])) {
        // Dotted builtins register under their full name (ta.sma), so an unknown
        // member keeps the namespace diagnostic instead of blaming its root.
        this.raiseNotAFunction(`Unknown function: ${dotted}()`);
      }
    }
    const callee = await this.resolveCallTarget(expr.callee, env);

    // Special: null as predicate — null(x) → isNull(x)
    if (callee.kind === 'null' && expr.callee.type === 'Literal') {
      const positional = await this.evalCallArgs(expr.args, env);
      return qsBool(isNull(positional[0]));
    }

    if (callee.kind !== 'function') {
      const resolved = await this.resolveNamespaceCall(expr, env);
      if (resolved) return resolved;

      if ((callee.kind === 'number' || callee.kind === 'boolean') && callee.series) {
        const positional = await this.evalCallArgs(expr.args, env);
        const offset = positional[0] ? toNumber(resolveValue(positional[0])) : 0;
        const series = callee.series;
        const result = series.get(offset) ?? qsNull();
        return withHistoricalSeries(result, series, offset);
      }

      // `a?.b()` is an explicit opt-in to null tolerance — stay silent, as JS does.
      if (expr.callee.type === 'OptionalChain') return qsNull();

      const message = await this.describeNotAFunction(expr, callee, env);
      if (FAIL_CLOSED_MODES.has(this.deps.getMode()) || message.startsWith('Unknown function:')) {
        this.raiseNotAFunction(message);
      }
      this.deps.logFn(message, LogLevel.WARN);
      return qsNull();
    }

    const positional = await this.evalCallArgs(expr.args, env);
    const ctx = this.currentContext();

    try {
      const result = callee.fn(positional, ctx);
      return result instanceof Promise ? await result : result;
    } catch (e) {
      if (e instanceof QuantScriptAbortError) throw e;
      if (e instanceof QuantScriptFailClosedError) throw e;
      if (e instanceof QuantScriptUnknownFunctionError) throw e;
      if (e instanceof QuantScriptUnknownVariableError) throw e;
      // A transient broker/data failure must NOT be laundered into `null` —
      // doing so turns a recoverable outage into a misleading "method on null"
      // fail-closed halt at the next use. Propagate it to the host instead.
      if (e instanceof QuantScriptTransientError) throw e;
      // An unknown trade outcome must reach the host as well. Laundering it into
      // `null` would let the script keep trading the same bar on a position it
      // cannot know, and the host must not replay the bar either.
      if (e instanceof QuantScriptTradeOutcomeUnknownError) throw e;
      if (e instanceof ReturnSignal) throw e;
      if (e instanceof ExitSignal) throw e;
      if (e instanceof BreakSignal) throw e;
      if (e instanceof ContinueSignal) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      this.deps.logFn(`[ERR] Runtime error: ${msg}`, LogLevel.ERROR);
      this.deps.runtimeCtx.errorCount++;
      return qsNull();
    }
  }

  private async resolveCallTarget(callee: AST.Expr, env: Environment): Promise<QSValue> {
    if (callee.type === 'Identifier') {
      return env.get(callee.name) ?? qsNull();
    }
    return this.evalExpr(callee, env);
  }

  /**
   * True when re-evaluating the expression cannot cause side effects, i.e. it
   * contains no function calls. Lets the diagnostic below inspect a call's
   * receiver without risking a second order submission.
   */
  private isPureExpr(expr: AST.Expr): boolean {
    if (expr.type === 'Identifier' || expr.type === 'Literal') return true;
    if (expr.type === 'MemberAccess') return this.isPureExpr(expr.object);
    return false;
  }

  /**
   * Describe a call whose target did not resolve to a function.
   *
   * For member-access callees the receiver is named separately from the property,
   * so a null receiver never reads as a missing method. That distinction matters
   * in QuantScript specifically: member access on null yields null, and division
   * by zero / NaN / any arithmetic touching null all produce null, so a null
   * receiver is far more common here than in JavaScript.
   */
  private async describeNotAFunction(expr: AST.FunctionCallExpr, callee: QSValue, env: Environment): Promise<string> {
    if (expr.callee.type === 'MemberAccess') {
      const property = expr.callee.property;
      const receiverName = this.exprToDottedName(expr.callee.object);
      const label = receiverName ?? 'expression';

      if (isNull(callee) && this.isPureExpr(expr.callee.object)) {
        const receiver = await this.evalExpr(expr.callee.object, env);
        if (isNull(receiver)) {
          // An undeclared receiver means the whole dotted name was meant to be a
          // builtin (namespaces are registered under their full dotted name).
          if (receiverName && expr.callee.object.type === 'Identifier' && !env.has(receiverName)) {
            return `Unknown function: ${receiverName}.${property}()`;
          }
          return `Cannot call .${property}() on null — '${label}' is null. ` +
            `In QuantScript a division by zero, a missing field, or any arithmetic ` +
            `involving null all evaluate to null — guard the value before calling .${property}().`;
        }
        return `Cannot call .${property}() on ${receiver.kind} '${label}' — no such method`;
      }
      return `Cannot call .${property}() on '${label}' — it resolved to ${qsToString(callee)}, not a function`;
    }

    if (expr.callee.type === 'Identifier') {
      if (!env.has(expr.callee.name)) return `Unknown function: ${expr.callee.name}()`;
      return `Cannot call '${expr.callee.name}()' — it holds ${qsToString(callee)}, not a function`;
    }

    return `Call target is not a function — it resolved to ${qsToString(callee)}`;
  }

  private async resolveNamespaceCall(expr: AST.FunctionCallExpr, env: Environment): Promise<QSValue | null> {
    if (expr.callee.type === 'MemberAccess') {
      const dottedName = this.exprToDottedName(expr.callee);
      if (dottedName) {
        const fn = env.get(dottedName);
        if (fn && fn.kind === 'function') {
          const positional = await this.evalCallArgs(expr.args, env);
          const ctx = this.currentContext();
          try {
            const result = fn.fn(positional, ctx);
            return result instanceof Promise ? await result : result;
          } catch (e) {
            if (e instanceof QuantScriptAbortError) throw e;
            if (e instanceof QuantScriptFailClosedError) throw e;
            if (e instanceof QuantScriptUnknownFunctionError) throw e;
            if (e instanceof QuantScriptUnknownVariableError) throw e;
            if (e instanceof ReturnSignal) throw e;
            if (e instanceof ExitSignal) throw e;
            if (e instanceof BreakSignal) throw e;
            if (e instanceof ContinueSignal) throw e;
            const msg = e instanceof Error ? e.message : String(e);
            this.deps.logFn(`[ERR] Runtime error in ${dottedName}: ${msg}`, LogLevel.ERROR);
            this.deps.runtimeCtx.errorCount++;
            return qsNull();
          }
        }
        if (fn) return fn;
      }
    }
    return null;
  }

  private async evalCallArgs(
    args: AST.CallArg[], env: Environment
  ): Promise<QSValue[]> {
    // Named args are rejected at parse time for expression calls; only
    // positional args can reach here.
    const positional: QSValue[] = [];
    for (const arg of args) {
      if (arg.type === 'NamedArg') continue;
      positional.push(await this.evalExpr(arg.value, env));
    }
    return positional;
  }

  // ── Object Literal ────────────────────────────────────────────────────────

  private async evalObjectLiteral(expr: AST.ObjectLiteral, env: Environment): Promise<QSValue> {
    const fields = new Map<string, QSValue>();
    for (const prop of expr.properties) {
      fields.set(prop.key, await this.evalExpr(prop.value, env));
    }
    return { kind: 'object', fields };
  }

  // ── Arrow Function ────────────────────────────────────────────────────────

  private evalArrowFunction(expr: AST.ArrowFunctionExpr, env: Environment): QSValue {
    const capturedEnv = env;
    const self = this;
    const fn: QSCallable = async (args, ctx) => {
      return self.withCallContext(ctx, async () => {
        const scope = capturedEnv.child();
        for (let i = 0; i < expr.params.length; i++) {
          scope.define(expr.params[i].name, args[i] ?? qsNull(), 'let');
        }
        if (Array.isArray(expr.body)) {
          try {
            for (const s of expr.body) {
              await self.execStatement(s, scope);
            }
          } catch (e) {
            if (e instanceof ReturnSignal) return e.value;
            throw e;
          }
          return qsNull();
        } else {
          return await self.evalExpr(expr.body, scope);
        }
      });
    };
    return { kind: 'function', fn };
  }

  // ── Nullish Coalescing ────────────────────────────────────────────────────

  private async evalNullishCoalesce(expr: AST.NullishCoalesceExpr, env: Environment): Promise<QSValue> {
    const left = await this.evalExpr(expr.left, env);
    if (left.kind !== 'null') return left;
    return await this.evalExpr(expr.right, env);
  }

  // ── Optional Chaining ─────────────────────────────────────────────────────

  private async evalOptionalChain(expr: AST.OptionalChainExpr, env: Environment): Promise<QSValue> {
    const obj = await this.evalExpr(expr.object, env);
    if (obj.kind === 'null') return qsNull();

    if (obj.kind === 'object') {
      return obj.fields.get(expr.property) ?? qsNull();
    }
    if (obj.kind === 'array') {
      const idx = parseInt(expr.property, 10);
      if (!isNaN(idx) && idx >= 0 && idx < obj.values.length) {
        return obj.values[idx];
      }
    }
    return qsNull();
  }

  // ── Template Literal ──────────────────────────────────────────────────────

  private async evalTemplateLiteral(expr: AST.TemplateLiteralExpr, env: Environment): Promise<QSValue> {
    let result = '';
    for (const part of expr.parts) {
      if (typeof part === 'string') {
        result += part;
      } else {
        const val = await this.evalExpr(part, env);
        result += qsToString(val);
      }
    }
    return qsString(result);
  }
}
