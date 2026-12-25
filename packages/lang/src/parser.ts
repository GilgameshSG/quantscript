// ── QuantScript — Parser (Chevrotain) ─────────────────────────────────────────
// JS-style syntax: curly braces, semicolons, const/let, function keyword.

import { EmbeddedActionsParser, type IToken, type TokenType } from 'chevrotain';
import * as T from './lexer.ts';
import type * as AST from './ast.ts';
import { tokenize } from './lexer.ts';
import { DATA_REQUEST_DATASETS } from './data-request.ts';
import {
  brokerConfigKeyError,
  symbolDefKeyError,
  symbolSessionKeyError,
  symbolSessionDayKeyError,
  symbolSessionIntervalKeyError,
} from './strategy-config.ts';

// ── QuantScript Parser ───────────────────────────────────────────────────────

class QuantScriptParser extends EmbeddedActionsParser {
  private static keywordTokens: TokenType[] = [];

  /** Diagnostics from argument and expression parsing (reset per parse). */
  public argErrors: string[] = [];

  /** Warnings channel (reset per parse). No declaration syntax earns one today. */
  public deprecationWarnings: string[] = [];

  constructor() {
    super(T.allTokens, { recoveryEnabled: true, nodeLocationTracking: 'full' });
    QuantScriptParser.keywordTokens = T.allTokens.filter(t =>
      t.CATEGORIES?.includes(T.Keyword) ?? false
    );
    this.buildParser();
    this.performSelfAnalysis();
  }

  // ── Top-Level Rule ─────────────────────────────────────────────────────────

  public script = this.RULE('script', (): AST.ScriptRoot => {
    this.skipSemis();
    const candlesDecls: AST.CandlesDeclaration[] = [];
    const ticksDecls: AST.TicksDeclaration[] = [];
    const brokerDecls: AST.BrokerDeclaration[] = [];
    const riskDecls: AST.RiskDeclaration[] = [];
    let modeDecl: AST.ModeDeclaration | null = null;

    // Parse top-level declarations (candles, ticks, broker, risk, mode) in any order
    while (this.lookaheadMatches(T.CandlesKw) || 
           this.lookaheadMatches(T.TicksKw) ||
           this.lookaheadMatches(T.BrokerKw) ||
           this.lookaheadMatches(T.RiskKw) ||
           this.lookaheadMatches(T.ModeKw)) {
      if (this.lookaheadMatches(T.CandlesKw)) {
        this.consumeTok(T.CandlesKw);
        this.consumeTok(T.LParen);
        const args = this.parseDeclArgs();
        this.checkNamedArgs(args, 'candles');
        this.checkCandlesInstrumentKeys(args);
        this.consumeTok(T.RParen);
        this.optionalSemi();
        candlesDecls.push({ type: 'CandlesDeclaration', args });
      } else if (this.lookaheadMatches(T.TicksKw)) {
        this.consumeTok(T.TicksKw);
        this.consumeTok(T.LParen);
        const args = this.parseDeclArgs();
        this.checkNamedArgs(args, 'ticks');
        this.consumeTok(T.RParen);
        this.optionalSemi();
        ticksDecls.push({ type: 'TicksDeclaration', args });
      } else if (this.lookaheadMatches(T.BrokerKw)) {
        this.consumeTok(T.BrokerKw);
        this.consumeTok(T.LParen);
        const args = this.parseDeclArgs();
        this.checkNamedArgs(args, 'broker');
        this.consumeTok(T.RParen);
        this.optionalSemi();
        brokerDecls.push({ type: 'BrokerDeclaration', args });
        this.checkBrokerConfigKeys(args);
      } else if (this.lookaheadMatches(T.RiskKw)) {
        this.consumeTok(T.RiskKw);
        this.consumeTok(T.LParen);
        const args = this.parseDeclArgs();
        this.checkNamedArgs(args, 'risk');
        this.consumeTok(T.RParen);
        this.optionalSemi();
        riskDecls.push({ type: 'RiskDeclaration', args });
      } else if (this.lookaheadMatches(T.ModeKw)) {
        this.consumeTok(T.ModeKw);
        this.consumeTok(T.LParen);
        const args = this.parseDeclArgs();
        this.checkNamedArgs(args, 'mode');
        this.consumeTok(T.RParen);
        this.optionalSemi();
        modeDecl = { type: 'ModeDeclaration', args };
      }
      this.skipSemis();
    }

    const body: AST.Statement[] = [];
    while (!this.isAtEnd()) {
      this.skipSemis();
      if (this.isAtEnd()) break;
      body.push(this.parseStatement());
      this.skipSemis();
    }

    // Extract data.loadCandles() calls from body (with or without callback)
    const dataLoadCalls: AST.DataLoadCall[] = [];
    // Extract data.request() calls from body — dataset reads the host prefetches
    // once per execution cycle. See tryExtractDataRequestCall for why they must
    // be liftable rather than evaluated in the bar loop.
    const dataRequestCalls: AST.DataRequestCall[] = [];
    const remainingBody: AST.Statement[] = [];
    for (const stmt of body) {
      const loadDataCall = this.tryExtractDataLoadCall(stmt);
      if (loadDataCall) {
        dataLoadCalls.push(loadDataCall);
        continue;
      }
      const dataRequestCall = this.tryExtractDataRequestCall(stmt);
      if (dataRequestCall) {
        dataRequestCalls.push(dataRequestCall);
        continue;
      }
      remainingBody.push(stmt);
    }

    // data.request() needs a host that holds the platform credential and runs a
    // decision cycle — only live/forwardtest do. In backtest it can never be
    // satisfied (thousands of bars, one fetch per cycle is meaningless), and a
    // silent null there would let a strategy trade a whole run with its gate
    // absent. Refused at parse time so it cannot deploy at all.
    if (dataRequestCalls.length > 0) {
      const mode = this.declaredModeType(modeDecl);
      if (mode !== 'live' && mode !== 'forwardtest') {
        this.argErrors.push(
          mode === 'backtest'
            ? 'Parse error: data.request() is not supported in backtest mode. ' +
              'Use backtests/tools/cv-prefetch.mjs to dump the window to a file and load it with ' +
              'data.loadCandles({ adapter: "csv", file: "..." }) instead.'
            : 'Parse error: data.request() requires mode({ type: "live" }) or mode({ type: "forwardtest" }). ' +
              'It reads a live dataset once per decision cycle, so it is unavailable in indicator mode and in backtest.'
        );
      }
    }

    return { type: 'ScriptRoot', body: remainingBody, candlesDecls, ticksDecls, brokerDecls, riskDecls, modeDecl, dataLoadCalls, dataRequestCalls };
  });

  // ── Statements ─────────────────────────────────────────────────────────────

  private parseStatement(): AST.Statement {
    if (this.lookaheadMatches(T.ConstKw)) return this.parseConstDecl();
    if (this.lookaheadMatches(T.LetKw)) return this.parseLetDecl();
    if (this.lookaheadMatches(T.VarKw)) return this.parseVarDecl();
    if (this.lookaheadMatches(T.FunctionKw)) return this.parseFunctionDecl();
    if (this.lookaheadMatches(T.IfKw)) return this.parseIfStatement();
    if (this.lookaheadMatches(T.ForKw)) return this.parseForOrForOfStatement();
    if (this.lookaheadMatches(T.WhileKw)) return this.parseWhileStatement();
    if (this.lookaheadMatches(T.BreakKw)) {
      this.consumeTok(T.BreakKw);
      this.optionalSemi();
      return { type: 'BreakStatement' };
    }
    if (this.lookaheadMatches(T.ContinueKw)) {
      this.consumeTok(T.ContinueKw);
      this.optionalSemi();
      return { type: 'ContinueStatement' };
    }
    if (this.lookaheadMatches(T.ReturnKw)) return this.parseReturnStatement();
    if (this.lookaheadMatches(T.SwitchKw)) return this.parseSwitchStatement();
    return this.parseExpressionOrAssignment();
  }

  // ── Variable Declarations ──────────────────────────────────────────────────

  private parseDestructuringPattern(): { names: string[]; initializer: AST.Expr } {
    this.consumeTok(T.LBracket);
    const names: string[] = [];
    names.push(this.consumeIdentifier());
    while (this.lookaheadMatches(T.Comma)) {
      this.consumeTok(T.Comma);
      if (this.lookaheadMatches(T.RBracket)) break;
      names.push(this.consumeIdentifier());
    }
    this.consumeTok(T.RBracket);
    this.consumeTok(T.Assign);
    const initializer = this.parseExpression();
    return { names, initializer };
  }

  private parseConstDecl(): AST.VariableDeclaration | AST.MultiDeclaration | AST.DestructuringDeclaration {
    this.consumeTok(T.ConstKw);
    if (this.lookaheadMatches(T.LBracket)) {
      const { names, initializer } = this.parseDestructuringPattern();
      this.optionalSemi();
      return { type: 'DestructuringDeclaration', kind: 'const', names, initializer };
    }
    return this.parseVarDeclList('const');
  }

  private parseLetDecl(): AST.VariableDeclaration | AST.MultiDeclaration | AST.DestructuringDeclaration {
    this.consumeTok(T.LetKw);
    if (this.lookaheadMatches(T.LBracket)) {
      const { names, initializer } = this.parseDestructuringPattern();
      this.optionalSemi();
      return { type: 'DestructuringDeclaration', kind: 'let', names, initializer };
    }
    return this.parseVarDeclList('let');
  }

  private parseVarDecl(): AST.VariableDeclaration | AST.MultiDeclaration | AST.DestructuringDeclaration {
    this.consumeTok(T.VarKw);
    if (this.lookaheadMatches(T.LBracket)) {
      const { names, initializer } = this.parseDestructuringPattern();
      this.optionalSemi();
      return { type: 'DestructuringDeclaration', kind: 'var', names, initializer };
    }
    return this.parseVarDeclList('var');
  }

  /** Parse one or more comma-separated declarations: `name = expr [, name = expr ...]` */
  private parseVarDeclList(kind: 'const' | 'let' | 'var'): AST.VariableDeclaration | AST.MultiDeclaration {
    const declarations: Array<{ name: string; initializer: AST.Expr }> = [];
    declarations.push({ name: this.consumeIdentifier(), initializer: this.parseAfterAssign() });
    while (this.lookaheadMatches(T.Comma)) {
      this.consumeTok(T.Comma);
      declarations.push({ name: this.consumeIdentifier(), initializer: this.parseAfterAssign() });
    }
    this.optionalSemi();
    if (declarations.length === 1) {
      return { type: 'VariableDeclaration', kind, name: declarations[0].name, initializer: declarations[0].initializer };
    }
    return { type: 'MultiDeclaration', kind, declarations };
  }

  /** Consume `=` and parse the initializer expression. */
  private parseAfterAssign(): AST.Expr {
    this.consumeTok(T.Assign);
    return this.parseExpression();
  }

  // ── Function Declaration ───────────────────────────────────────────────────

  private parseFunctionDecl(): AST.FunctionDeclaration {
    this.consumeTok(T.FunctionKw);
    const name = this.consumeIdentifier();
    this.consumeTok(T.LParen);
    const params = this.parseParameterList();
    this.consumeTok(T.RParen);
    const body = this.parseBraceBlock();
    return { type: 'FunctionDeclaration', name, params, body: body as AST.Statement[], isMethod: false, exported: false };
  }

  private parseParameterList(): AST.Parameter[] {
    const params: AST.Parameter[] = [];
    if (this.lookaheadMatches(T.RParen)) return params;
    params.push(this.parseParameter());
    while (this.lookaheadMatches(T.Comma)) {
      this.consumeTok(T.Comma);
      if (this.lookaheadMatches(T.RParen)) break;
      params.push(this.parseParameter());
    }
    return params;
  }

  private parseParameter(): AST.Parameter {
    const name = this.consumeIdentifier();
    let defaultValue: AST.Expr | undefined;
    if (this.lookaheadMatches(T.Assign)) {
      this.consumeTok(T.Assign);
      defaultValue = this.parseExpression();
    }
    return { name, default: defaultValue };
  }

  // ── Control Flow ───────────────────────────────────────────────────────────

  private parseIfStatement(): AST.IfStatement {
    this.consumeTok(T.IfKw);
    this.consumeTok(T.LParen);
    const condition = this.parseExpression();
    this.consumeTok(T.RParen);
    const consequent = this.parseBodyOrSingleStatement();

    let alternate: AST.Statement[] | AST.IfStatement | undefined;
    this.skipSemis();
    if (this.lookaheadMatches(T.ElseKw)) {
      this.consumeTok(T.ElseKw);
      if (this.lookaheadMatches(T.IfKw)) {
        alternate = this.parseIfStatement();
      } else {
        alternate = this.parseBodyOrSingleStatement();
      }
    }
    return { type: 'IfStatement', condition, consequent: consequent as AST.Statement[], alternate: alternate as any };
  }

  /** Disambiguate for...of vs C-style for loop. */
  private parseForOrForOfStatement(): AST.ForStatement | AST.ForOfStatement {
    // Look ahead to determine if this is `for (const/let x of expr)` or `for (init; cond; update)`
    // If we see `for (const IDENT of` or `for (let IDENT of`, it's a for...of
    const saved = this.LA(1);
    this.consumeTok(T.ForKw);
    this.consumeTok(T.LParen);

    // Check for for...of: (const|let) IDENT of
    if ((this.lookaheadMatches(T.ConstKw) || this.lookaheadMatches(T.LetKw))) {
      const kindTok = this.LA(1);
      // Peek ahead: const IDENT of  or  let IDENT of
      const second = this.LA(2);
      const third = this.LA(3);
      if (second.tokenType === T.Identifier && third.tokenType === T.OfKw) {
        // for...of loop
        this.consumeAny(); // consume const/let
        const variable = this.consumeIdentifier();
        this.consumeTok(T.OfKw);
        const iterable = this.parseExpression();
        this.consumeTok(T.RParen);
        const body = this.parseBodyOrSingleStatement();
        return { type: 'ForOfStatement', variable, iterable, body: body as AST.Statement[] };
      }
    }

    // C-style for loop
    let init: AST.Statement | null = null;
    if (!this.lookaheadMatches(T.Semicolon)) {
      if (this.lookaheadMatches(T.LetKw)) {
        this.consumeTok(T.LetKw);
        if (this.lookaheadMatches(T.LBracket)) {
          const { names, initializer } = this.parseDestructuringPattern();
          init = { type: 'DestructuringDeclaration', kind: 'let', names, initializer };
        } else {
          const name = this.consumeIdentifier();
          this.consumeTok(T.Assign);
          const initializer = this.parseExpression();
          init = { type: 'VariableDeclaration', kind: 'let', name, initializer };
        }
      } else {
        init = this.parseExpressionOrAssignment(false);
      }
    }
    this.consumeTok(T.Semicolon);

    let condition: AST.Expr | null = null;
    if (!this.lookaheadMatches(T.Semicolon)) {
      condition = this.parseExpression();
    }
    this.consumeTok(T.Semicolon);

    let update: AST.Expr | null = null;
    if (!this.lookaheadMatches(T.RParen)) {
      let expr = this.parseExpression();
      if (this.lookaheadMatches(T.PlusAssign) || this.lookaheadMatches(T.MinusAssign) ||
          this.lookaheadMatches(T.StarAssign) || this.lookaheadMatches(T.SlashAssign)) {
        const opImage = this.LA(1).image;
        this.consumeAny();
        const value = this.parseExpression();
        update = { type: 'BinaryExpr', operator: `__assign_${opImage}`, left: expr, right: value } as any;
      } else if (this.lookaheadMatches(T.Assign)) {
        this.consumeTok(T.Assign);
        const value = this.parseExpression();
        update = { type: 'BinaryExpr', operator: '__assign_=', left: expr, right: value } as any;
      } else {
        update = expr;
      }
    }
    this.consumeTok(T.RParen);

    const body = this.parseBodyOrSingleStatement();
    return { type: 'ForStatement', init, condition, update, body: body as AST.Statement[] };
  }

  private parseWhileStatement(): AST.WhileStatement {
    this.consumeTok(T.WhileKw);
    this.consumeTok(T.LParen);
    const condition = this.parseExpression();
    this.consumeTok(T.RParen);
    const body = this.parseBodyOrSingleStatement();
    return { type: 'WhileStatement', condition, body: body as AST.Statement[] };
  }

  private parseReturnStatement(): AST.ReturnStatement {
    this.consumeTok(T.ReturnKw);
    let value: AST.Expr | undefined;
    if (!this.lookaheadMatches(T.Semicolon) && !this.isAtEnd()) {
      value = this.parseExpression();
    }
    this.optionalSemi();
    return { type: 'ReturnStatement', value };
  }

  // ── Switch Statement ───────────────────────────────────────────────────────

  private parseSwitchStatement(): AST.SwitchStatement {
    this.consumeTok(T.SwitchKw);
    this.consumeTok(T.LParen);
    const discriminant = this.parseExpression();
    this.consumeTok(T.RParen);
    this.consumeTok(T.LBrace);

    const cases: AST.SwitchCase[] = [];
    this.skipSemis();
    while (!this.lookaheadMatches(T.RBrace) && !this.isAtEnd()) {
      if (this.lookaheadMatches(T.CaseKw)) {
        this.consumeTok(T.CaseKw);
        const test = this.parseExpression();
        this.consumeTok(T.Colon);
        const consequent: AST.Statement[] = [];
        this.skipSemis();
        while (
          !this.lookaheadMatches(T.CaseKw) &&
          !this.lookaheadMatches(T.DefaultKw) &&
          !this.lookaheadMatches(T.RBrace) &&
          !this.isAtEnd()
        ) {
          consequent.push(this.parseStatement());
          this.skipSemis();
        }
        cases.push({ test, consequent });
      } else if (this.lookaheadMatches(T.DefaultKw)) {
        this.consumeTok(T.DefaultKw);
        this.consumeTok(T.Colon);
        const consequent: AST.Statement[] = [];
        this.skipSemis();
        while (
          !this.lookaheadMatches(T.CaseKw) &&
          !this.lookaheadMatches(T.DefaultKw) &&
          !this.lookaheadMatches(T.RBrace) &&
          !this.isAtEnd()
        ) {
          consequent.push(this.parseStatement());
          this.skipSemis();
        }
        cases.push({ test: null, consequent });
      } else {
        // Skip unexpected token
        this.consumeAny();
        this.skipSemis();
      }
    }
    this.consumeTok(T.RBrace);
    return { type: 'SwitchStatement', discriminant, cases };
  }

  // ── Expression or Assignment ───────────────────────────────────────────────

  private parseExpressionOrAssignment(consumeSemi = true): AST.Statement {
    let expr = this.parseExpression();

    if (this.lookaheadMatches(T.Assign)) {
      this.consumeTok(T.Assign);
      const value = this.parseExpression();
      if (consumeSemi) this.optionalSemi();
      return { type: 'Assignment', target: expr, value };
    }
    if (this.lookaheadMatches(T.PlusAssign)) {
      this.consumeTok(T.PlusAssign);
      const value = this.parseExpression();
      if (consumeSemi) this.optionalSemi();
      return { type: 'CompoundAssignment', target: expr, operator: '+=', value };
    }
    if (this.lookaheadMatches(T.MinusAssign)) {
      this.consumeTok(T.MinusAssign);
      const value = this.parseExpression();
      if (consumeSemi) this.optionalSemi();
      return { type: 'CompoundAssignment', target: expr, operator: '-=', value };
    }
    if (this.lookaheadMatches(T.StarAssign)) {
      this.consumeTok(T.StarAssign);
      const value = this.parseExpression();
      if (consumeSemi) this.optionalSemi();
      return { type: 'CompoundAssignment', target: expr, operator: '*=', value };
    }
    if (this.lookaheadMatches(T.SlashAssign)) {
      this.consumeTok(T.SlashAssign);
      const value = this.parseExpression();
      if (consumeSemi) this.optionalSemi();
      return { type: 'CompoundAssignment', target: expr, operator: '/=', value };
    }

    if (consumeSemi) this.optionalSemi();
    return { type: 'ExpressionStatement', expression: expr };
  }

  // ── Brace Block ────────────────────────────────────────────────────────────

  private parseBraceBlock(): AST.Statement[] {
    this.consumeTok(T.LBrace);
    const stmts: AST.Statement[] = [];
    this.skipSemis();
    while (!this.lookaheadMatches(T.RBrace) && !this.isAtEnd()) {
      stmts.push(this.parseStatement());
      this.skipSemis();
    }
    this.consumeTok(T.RBrace);
    return stmts;
  }

  /**
   * Parse either a brace block `{ ... }` or a single statement (wrapped in an array).
   * Enables JavaScript-style braceless bodies for if/else/while/for:
   *   if (x) doSomething();
   *   if (x) return 1;
   */
  private parseBodyOrSingleStatement(): AST.Statement[] {
    if (this.lookaheadMatches(T.LBrace)) {
      return this.parseBraceBlock();
    }
    const stmt = this.parseStatement();
    return [stmt];
  }

  // ── Expression Parsing (precedence climbing) ───────────────────────────────

  private parseExpression(): AST.Expr {
    return this.parseNullishCoalescing();
  }

  private parseNullishCoalescing(): AST.Expr {
    let left = this.parseTernary();
    while (this.lookaheadMatches(T.NullishCoalesce)) {
      this.consumeTok(T.NullishCoalesce);
      const right = this.parseTernary();
      left = { type: 'NullishCoalesce', left, right };
    }
    return left;
  }

  private parseTernary(): AST.Expr {
    let expr = this.parseLogicalOr();
    if (this.lookaheadMatches(T.QuestionMark)) {
      this.consumeTok(T.QuestionMark);
      const consequent = this.parseExpression();
      this.consumeTok(T.Colon);
      const alternate = this.parseExpression();
      return { type: 'TernaryExpr', condition: expr, consequent, alternate };
    }
    return expr;
  }

  private parseLogicalOr(): AST.Expr {
    let left = this.parseLogicalAnd();
    while (this.lookaheadMatches(T.Or)) {
      this.consumeTok(T.Or);
      const right = this.parseLogicalAnd();
      left = { type: 'BinaryExpr', operator: '||', left, right };
    }
    return left;
  }

  private parseLogicalAnd(): AST.Expr {
    let left = this.parseEquality();
    while (this.lookaheadMatches(T.And)) {
      this.consumeTok(T.And);
      const right = this.parseEquality();
      left = { type: 'BinaryExpr', operator: '&&', left, right };
    }
    return left;
  }

  private parseEquality(): AST.Expr {
    let left = this.parseComparison();
    while (
      this.lookaheadMatches(T.EqualEqual) || this.lookaheadMatches(T.NotEqual) ||
      this.lookaheadMatches(T.StrictEqual) || this.lookaheadMatches(T.StrictNotEqual)
    ) {
      const op = this.LA(1).image;
      this.consumeAny();
      const right = this.parseComparison();
      left = { type: 'BinaryExpr', operator: op, left, right };
    }
    return left;
  }

  private parseComparison(): AST.Expr {
    let left = this.parseAddition();
    while (
      this.lookaheadMatches(T.GreaterThan) || this.lookaheadMatches(T.LessThan) ||
      this.lookaheadMatches(T.GreaterEqual) || this.lookaheadMatches(T.LessEqual)
    ) {
      const op = this.LA(1).image;
      this.consumeAny();
      const right = this.parseAddition();
      left = { type: 'BinaryExpr', operator: op, left, right };
    }
    return left;
  }

  private parseAddition(): AST.Expr {
    let left = this.parseMultiplication();
    while (this.lookaheadMatches(T.Plus) || this.lookaheadMatches(T.Minus)) {
      const op = this.LA(1).image;
      this.consumeAny();
      const right = this.parseMultiplication();
      left = { type: 'BinaryExpr', operator: op, left, right };
    }
    return left;
  }

  private parseMultiplication(): AST.Expr {
    let left = this.parseExponentiation();
    while (this.lookaheadMatches(T.Star) || this.lookaheadMatches(T.Slash) || this.lookaheadMatches(T.Percent)) {
      const op = this.LA(1).image;
      this.consumeAny();
      const right = this.parseExponentiation();
      left = { type: 'BinaryExpr', operator: op, left, right };
    }
    return left;
  }

  private parseExponentiation(): AST.Expr {
    const base = this.parseUnary();
    if (this.lookaheadMatches(T.Power)) {
      this.consumeTok(T.Power);
      const exp = this.parseExponentiation();
      return { type: 'BinaryExpr', operator: '**', left: base, right: exp };
    }
    return base;
  }

  private parseUnary(): AST.Expr {
    if (this.lookaheadMatches(T.Increment)) {
      this.consumeTok(T.Increment);
      const operand = this.parseUnary();
      return { type: 'UpdateExpr', operator: '++', operand, prefix: true };
    }
    if (this.lookaheadMatches(T.Decrement)) {
      this.consumeTok(T.Decrement);
      const operand = this.parseUnary();
      return { type: 'UpdateExpr', operator: '--', operand, prefix: true };
    }
    if (this.lookaheadMatches(T.Minus)) {
      this.consumeTok(T.Minus);
      const operand = this.parseUnary();
      return { type: 'UnaryExpr', operator: '-', operand };
    }
    if (this.lookaheadMatches(T.Not)) {
      this.consumeTok(T.Not);
      const operand = this.parseUnary();
      return { type: 'UnaryExpr', operator: '!', operand };
    }
    return this.parsePostfix();
  }

  // ── Postfix (member access, function call, array indexing, optional chain) ─

  private parsePostfix(): AST.Expr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.lookaheadMatches(T.Dot)) {
        this.consumeTok(T.Dot);
        const property = this.consumeIdentifier();
        expr = { type: 'MemberAccess', object: expr, property };
        continue;
      }
      if (this.lookaheadMatches(T.OptionalChain)) {
        this.consumeTok(T.OptionalChain);
        const property = this.consumeIdentifier();
        expr = { type: 'OptionalChain', object: expr, property };
        continue;
      }
      if (this.lookaheadMatches(T.LParen)) {
        this.consumeTok(T.LParen);
        const args = this.parseCallArgs();
        this.consumeTok(T.RParen);
        expr = { type: 'FunctionCall', callee: expr, args };
        continue;
      }
      if (this.lookaheadMatches(T.LBracket)) {
        this.consumeTok(T.LBracket);
        const index = this.parseExpression();
        this.consumeTok(T.RBracket);
        if (index.type === 'Literal') {
          const prop = String((index as any).value);
          expr = { type: 'MemberAccess', object: expr, property: prop };
        } else {
          expr = { type: 'HistoricalRef', operand: expr, offset: index };
        }
        continue;
      }
      break;
    }
    // Postfix increment/decrement
    if (this.lookaheadMatches(T.Increment)) {
      this.consumeTok(T.Increment);
      expr = { type: 'UpdateExpr', operator: '++', operand: expr, prefix: false };
    }
    if (this.lookaheadMatches(T.Decrement)) {
      this.consumeTok(T.Decrement);
      expr = { type: 'UpdateExpr', operator: '--', operand: expr, prefix: false };
    }
    return expr;
  }

  // ── Primary Expressions ────────────────────────────────────────────────────

  private parsePrimary(): AST.Expr {
    // Parenthesized expression or arrow function
    if (this.lookaheadMatches(T.LParen)) {
      return this.parseParenOrArrow();
    }

    // Array literal
    if (this.lookaheadMatches(T.LBracket)) {
      this.consumeTok(T.LBracket);
      const elements: AST.Expr[] = [];
      if (!this.lookaheadMatches(T.RBracket)) {
        elements.push(this.parseExpression());
        while (this.lookaheadMatches(T.Comma)) {
          this.consumeTok(T.Comma);
          if (this.lookaheadMatches(T.RBracket)) break;
          elements.push(this.parseExpression());
        }
      }
      this.consumeTok(T.RBracket);
      return { type: 'ArrayLiteral', elements };
    }

    // Object literal
    if (this.lookaheadMatches(T.LBrace)) {
      return this.parseObjectLiteral();
    }

    // Integer literal
    if (this.lookaheadMatches(T.IntegerLiteral)) {
      const tok = this.consumeTok(T.IntegerLiteral);
      return { type: 'Literal', value: parseInt(tok.image, 10), literalType: 'int' };
    }
    // Float literal
    if (this.lookaheadMatches(T.FloatLiteral)) {
      const tok = this.consumeTok(T.FloatLiteral);
      return { type: 'Literal', value: parseFloat(tok.image), literalType: 'float' };
    }
    // String literal
    if (this.lookaheadMatches(T.StringLiteral)) {
      const tok = this.consumeTok(T.StringLiteral);
      const raw = tok.image.slice(1, -1).replace(/\\(.)/g, '$1');
      return { type: 'Literal', value: raw, literalType: 'string' };
    }
    // Template literal
    if (this.lookaheadMatches(T.TemplateLiteral)) {
      return this.parseTemplateLiteral();
    }
    // Boolean literals
    if (this.lookaheadMatches(T.TrueKw)) {
      this.consumeTok(T.TrueKw);
      return { type: 'Literal', value: true, literalType: 'bool' };
    }
    if (this.lookaheadMatches(T.FalseKw)) {
      this.consumeTok(T.FalseKw);
      return { type: 'Literal', value: false, literalType: 'bool' };
    }
    // null literal
    if (this.lookaheadMatches(T.NullKw)) {
      this.consumeTok(T.NullKw);
      return { type: 'Literal', value: null, literalType: 'null' };
    }

    // Identifier (including keywords used as identifiers in certain contexts)
    if (this.lookaheadMatches(T.Identifier) || this.isKeywordAhead()) {
      const name = this.consumeIdentifier();
      return { type: 'Identifier', name };
    }

    // Recover so later errors can be reported, but never accept a missing
    // operand as a literal value in a valid script.
    if (this.isAtEnd()) {
      this.argErrors.push('Parse error: Expected an expression at end of input.');
    } else {
      const tok = this.LA(1);
      this.argErrors.push(
        `Parse error at line ${tok.startLine}:${tok.startColumn}: Expected an expression, got '${tok.image}'.`,
      );
      this.consumeAny();
    }

    return { type: 'Literal', value: null, literalType: 'null' };
  }

  // ── Parenthesized Expression or Arrow Function ─────────────────────────────

  /**
   * Disambiguate between `(expr)` and `(params) => body`.
   * We look ahead for the `=>` token after the closing `)`.
   */
  private parseParenOrArrow(): AST.Expr {
    // Try to detect arrow function: look for `=>` after matching `)`
    if (this.isArrowFunction()) {
      return this.parseArrowFunction();
    }

    // Regular parenthesized expression
    this.consumeTok(T.LParen);
    const expr = this.parseExpression();
    this.consumeTok(T.RParen);
    return expr;
  }

  /**
   * Heuristic: scan tokens from current position to find matching `)` and check if `=>` follows.
   */
  private isArrowFunction(): boolean {
    let depth = 0;
    let i = 1;
    while (true) {
      const tok = this.LA(i);
      if (tok.tokenType === undefined || tok.tokenType.name === 'EOF') return false;
      if (tok.tokenType === T.LParen) depth++;
      else if (tok.tokenType === T.RParen) {
        depth--;
        if (depth === 0) {
          // Check if next token after `)` is `=>`
          const next = this.LA(i + 1);
          return next.tokenType === T.FatArrow;
        }
      }
      i++;
      if (i > 100) return false; // safety limit
    }
  }

  private parseArrowFunction(): AST.ArrowFunctionExpr {
    this.consumeTok(T.LParen);
    const params = this.parseParameterList();
    this.consumeTok(T.RParen);
    this.consumeTok(T.FatArrow);

    // Block body or expression body
    if (this.lookaheadMatches(T.LBrace)) {
      const body = this.parseBraceBlock();
      return { type: 'ArrowFunction', params, body: body as AST.Statement[] };
    }
    const body = this.parseExpression();
    return { type: 'ArrowFunction', params, body };
  }

  // ── Template Literal ───────────────────────────────────────────────────────

  private parseTemplateLiteral(): AST.TemplateLiteralExpr {
    const tok = this.consumeTok(T.TemplateLiteral);
    const raw = tok.image.slice(1, -1); // remove backticks
    const parts: (string | AST.Expr)[] = [];
    // Simple template literal parsing: split on ${...}
    let current = '';
    let i = 0;
    while (i < raw.length) {
      if (raw[i] === '$' && raw[i + 1] === '{') {
        if (current) parts.push(current);
        current = '';
        i += 2;
        let depth = 1;
        let exprStr = '';
        while (i < raw.length && depth > 0) {
          if (raw[i] === '{') depth++;
          else if (raw[i] === '}') {
            depth--;
            if (depth === 0) break;
          }
          exprStr += raw[i];
          i++;
        }
        i++; // skip closing }
        // Parse the expression string by tokenizing and parsing
        const { tokens, errors } = tokenize(exprStr);
        if (errors.length === 0 && tokens.length > 0) {
          // Use a sub-parse for the expression
          const subParser = new QuantScriptParser();
          subParser.input = tokens;
          try {
            const expr = subParser.parseExpression();
            parts.push(expr);
          } catch {
            parts.push({ type: 'Literal', value: exprStr, literalType: 'string' });
          }
        } else {
          parts.push({ type: 'Literal', value: exprStr, literalType: 'string' });
        }
      } else {
        current += raw[i];
        i++;
      }
    }
    if (current) parts.push(current);
    return { type: 'TemplateLiteral', parts };
  }

  // ── Object Literal ─────────────────────────────────────────────────────────

  private parseObjectLiteral(): AST.ObjectLiteral {
    this.consumeTok(T.LBrace);
    const properties: Array<{ key: string; value: AST.Expr }> = [];
    this.skipSemis();
    while (!this.lookaheadMatches(T.RBrace) && !this.isAtEnd()) {
      // Quoted keys allow names that are not identifiers, e.g. the per-broker
      // symbol map { "demotrader.net": "XAUUSD" }. Unescaped like string values.
      // A quoted key must be followed by ':' — shorthand is identifier-only.
      if (this.lookaheadMatches(T.StringLiteral)) {
        const tok = this.consumeTok(T.StringLiteral);
        const key = tok.image.slice(1, -1).replace(/\\(.)/g, '$1');
        this.consumeTok(T.Colon);
        const value = this.parseExpression();
        properties.push({ key, value });
      } else {
        const key = this.consumeIdentifier();
        // ES6 shorthand: { symbol } ≡ { symbol: symbol }
        if (this.lookaheadMatches(T.Colon)) {
          this.consumeTok(T.Colon);
          const value = this.parseExpression();
          properties.push({ key, value });
        } else {
          properties.push({ key, value: { type: 'Identifier', name: key } });
        }
      }
      this.skipSemis();
      if (this.lookaheadMatches(T.Comma)) {
        this.consumeTok(T.Comma);
        this.skipSemis();
      }
    }
    this.consumeTok(T.RBrace);
    return { type: 'ObjectLiteral', properties };
  }

  // ── Call Arguments ─────────────────────────────────────────────────────────

  // Declaration arguments: the `identifier ':' expression` shape is recognised here
  // only so it can be rejected with a message that shows the working spelling —
  // see checkNamedArgs. Object literals and positionals are the grammar.
  private parseDeclArgs(): AST.CallArg[] {
    const args: AST.CallArg[] = [];
    if (this.lookaheadMatches(T.RParen)) return args;

    args.push(this.parseDeclArg());
    while (this.lookaheadMatches(T.Comma)) {
      this.consumeTok(T.Comma);
      if (this.lookaheadMatches(T.RParen)) break;
      args.push(this.parseDeclArg());
    }
    return args;
  }

  private parseDeclArg(): AST.CallArg {
    // Named arg: identifier ':' expression. Still consumed for error reporting and
    // recovery, then rejected by checkNamedArgs.
    if (this.lookaheadMatches(T.Identifier) && this.LA(2).tokenType === T.Colon) {
      const nameToken = this.consumeTok(T.Identifier);
      this.consumeTok(T.Colon);
      const value = this.parseExpression();
      return { type: 'NamedArg', name: nameToken.image, value };
    }

    const value = this.parseExpression();
    return { type: 'PositionalArg', value };
  }

  /** The spelling each declaration expects — quoted back in the error message. */
  private static readonly declShapes: Record<string, string> = {
    mode: 'mode({ type: "backtest" })',
    candles: 'candles({ symbol: "BTCUSD", resolution: "1h" })',
    ticks: 'ticks({ symbol: "EURUSD", adapter: "demotrader.net" })',
    broker: 'broker({ adapter: "sim", config: { initial_capital: 10000 } })',
    risk: 'risk({ max_position_pct: 20, daily_loss_limit: 3 })',
  };

  /**
   * Reject the Python/Pine named-argument spelling in a top-level declaration.
   *
   * `mode(mode_type: "live")` was never valid JavaScript and is not needed —
   * `mode({ mode_type: "live" })` means exactly the same thing to every field
   * reader in strategy-config.ts. One error per declaration (a declaration that
   * names five fields still reads as one mistake), and the script aborts as it
   * does for a named argument in a function call.
   */
  private checkNamedArgs(args: AST.CallArg[], declName: string): void {
    const named = args.find(a => a.type === 'NamedArg');
    if (!named || named.type !== 'NamedArg') return;
    const shape = QuantScriptParser.declShapes[declName] ?? `${declName}({ ... })`;
    this.argErrors.push(
      `Parse error: ${declName}() does not accept named-arg syntax (got '${named.name}:'). ` +
      `Use object syntax: ${shape}`
    );
  }

  /**
   * Refuse unknown broker() config keys at parse time so a misspelled key
   * fails before any candles are loaded. simEngineConfigFromObject throws the
   * same error for hosts that bypass the parser.
   */
  private checkBrokerConfigKeys(args: AST.CallArg[]): void {
    const objArg = args.find(a => a.type === 'PositionalArg' && a.value.type === 'ObjectLiteral');
    if (!objArg || objArg.type !== 'PositionalArg' || objArg.value.type !== 'ObjectLiteral') return;
    for (const prop of objArg.value.properties) {
      if (prop.key !== 'config' || prop.value.type !== 'ObjectLiteral') continue;
      for (const cfgProp of prop.value.properties) {
        const message = brokerConfigKeyError(cfgProp.key);
        if (message) this.argErrors.push(`Parse error: ${message}`);
      }
    }
  }

  /**
   * Refuse unknown keys inside candles({ instruments: { SYM: {...} } }) at parse
   * time so a misspelled field fails before any data is fetched. Value and range
   * checks run at run start in symbol-resolution.ts — object literal properties
   * carry no source location to point at.
   */
  private checkCandlesInstrumentKeys(args: AST.CallArg[]): void {
    const objArg = args.find(a => a.type === 'PositionalArg' && a.value.type === 'ObjectLiteral');
    if (!objArg || objArg.type !== 'PositionalArg' || objArg.value.type !== 'ObjectLiteral') return;
    for (const prop of objArg.value.properties) {
      if (prop.key !== 'instruments' || prop.value.type !== 'ObjectLiteral') continue;
      for (const defProp of prop.value.properties) {
        if (defProp.value.type !== 'ObjectLiteral') continue;
        for (const field of defProp.value.properties) {
          const message = symbolDefKeyError(field.key);
          if (message) this.argErrors.push(`Parse error: ${message}`);
          if (field.key === 'sessions' && field.value.type === 'ObjectLiteral') {
            this.checkSessionKeys(field.value);
          }
        }
      }
    }
  }

  private checkSessionKeys(sessionsObj: AST.ObjectLiteral): void {
    for (const s of sessionsObj.properties) {
      const sMessage = symbolSessionKeyError(s.key);
      if (sMessage) this.argErrors.push(`Parse error: ${sMessage}`);
      if ((s.key !== 'quotes' && s.key !== 'tradable') || s.value.type !== 'ObjectLiteral') continue;
      for (const day of s.value.properties) {
        const dMessage = symbolSessionDayKeyError(day.key);
        if (dMessage) this.argErrors.push(`Parse error: ${dMessage}`);
        if (day.value.type !== 'ArrayLiteral') continue;
        for (const el of day.value.elements) {
          if (el.type !== 'ObjectLiteral') continue;
          for (const iv of el.properties) {
            const iMessage = symbolSessionIntervalKeyError(iv.key);
            if (iMessage) this.argErrors.push(`Parse error: ${iMessage}`);
          }
        }
      }
    }
  }

  // Expression-call arguments: positional only. A named-arg pattern is still
  // consumed for recovery, but recorded as a parse error so every offending
  // site is reported in a single pass.
  private parseCallArgs(): AST.CallArg[] {
    const args: AST.CallArg[] = [];
    if (this.lookaheadMatches(T.RParen)) return args;

    args.push(this.parseCallArg());
    while (this.lookaheadMatches(T.Comma)) {
      this.consumeTok(T.Comma);
      if (this.lookaheadMatches(T.RParen)) break;
      args.push(this.parseCallArg());
    }
    return args;
  }

  private parseCallArg(): AST.CallArg {
    // Named-arg pattern: reject with a hint, then recover as positional
    if (this.lookaheadMatches(T.Identifier) && this.LA(2).tokenType === T.Colon) {
      const nameToken = this.consumeTok(T.Identifier);
      this.consumeTok(T.Colon);
      this.argErrors.push(
        `Parse error at line ${nameToken.startLine}:${nameToken.startColumn}: ` +
        `Named arguments are not supported in function calls (got '${nameToken.image}:'). ` +
        `Use positional arguments (e.g. input.int(14, "RSI", 2, 50)) or a single object argument ` +
        `(e.g. trade.buy({ symbol: "BTCUSD", qty: 1 })). ` +
        `Top-level declarations take an object literal too: mode({ type: "backtest" }).`
      );
      const value = this.parseExpression();
      return { type: 'PositionalArg', value };
    }

    const value = this.parseExpression();
    return { type: 'PositionalArg', value };
  }

  // ── Utility Methods ────────────────────────────────────────────────────────

  private consumeTok(tokenType: TokenType): IToken {
    return super.consume(1, tokenType);
  }

  private consumeIdentifier(): string {
    const token = this.LA(1);
    if (token.tokenType === T.Identifier || QuantScriptParser.keywordTokens.includes(token.tokenType)) {
      this.consumeAny();
      return token.image;
    }
    this.consumeAny();
    return token.image;
  }

  private lookaheadMatches(tokenType: TokenType): boolean {
    return this.LA(1).tokenType === tokenType;
  }

  private isKeywordAhead(): boolean {
    return QuantScriptParser.keywordTokens.includes(this.LA(1).tokenType);
  }

  private consumeAny(): void {
    const tok = this.LA(1);
    if (tok.tokenType !== undefined && tok.tokenType.name !== 'EOF') {
      super.consume(1, tok.tokenType);
    }
  }

  private isAtEnd(): boolean {
    return this.LA(1).tokenType.name === 'EOF' || this.LA(1).tokenType === undefined;
  }

  private skipSemis(): void {
    while (this.lookaheadMatches(T.Semicolon)) {
      this.consumeTok(T.Semicolon);
    }
  }

  private optionalSemi(): void {
    if (this.lookaheadMatches(T.Semicolon)) {
      this.consumeTok(T.Semicolon);
    } else if (!this.isAtEnd()) {
      this.consumeTok(T.Semicolon); // triggers parse error with expected ';'
    }
  }

  /**
   * Try to extract a data.loadCandles() call from a statement.
   * Matches: var/let/const NAME = data.loadCandles({ adapter: "...", symbol: "...", resolution_type: "...", ... });
   * Returns a DataLoadCall AST node if matched, null otherwise.
   */
  private tryExtractDataLoadCall(stmt: AST.Statement): AST.DataLoadCall | null {
    if (stmt.type !== 'VariableDeclaration') return null;
    const init = stmt.initializer;
    if (init.type !== 'FunctionCall') return null;

    // Check callee is data.loadCandles
    const callee = init.callee;
    if (callee.type !== 'MemberAccess') return null;
    if (callee.property !== 'loadCandles') return null;
    if (callee.object.type !== 'Identifier' || callee.object.name !== 'data') return null;

    // Single object-literal argument — extract from its literal-valued fields
    const onlyArg = init.args.length === 1 ? init.args[0] : undefined;
    if (!onlyArg || onlyArg.type !== 'PositionalArg' || onlyArg.value.type !== 'ObjectLiteral') return null;
    const objArg = onlyArg.value;

    let provider: string | null = null;
    let symbol: string | null = null;
    let timeframe: string | null = null;

    const result: AST.DataLoadCall = {
      type: 'DataLoadCall',
      varName: stmt.name,
      provider: '',
      symbol: '',
      timeframe: '',
    };

    for (const prop of objArg.properties) {
      const value = prop.value;
      switch (prop.key) {
        case 'adapter':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            provider = value.value;
          }
          break;
        case 'symbol':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            symbol = value.value;
          }
          break;
        case 'resolution':
        case 'resolution_type':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            timeframe ??= value.value;
          }
          break;
        case 'file':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            result.file = value.value;
          }
          break;
        case 'callback':
          result.callbackExpr = value;
          break;
        case 'bars':
          if (value.type === 'Literal' && typeof value.value === 'number') {
            result.bars = value.value;
          }
          break;
        case 'from_timestamp':
          if (value.type === 'Literal' && typeof value.value === 'number') {
            result.from = value.value;
          }
          break;
        case 'from':
          // backward-compat alias
          if (value.type === 'Literal' && typeof value.value === 'number') {
            result.from ??= value.value;
          }
          break;
        case 'to_timestamp':
          if (value.type === 'Literal' && typeof value.value === 'number') {
            result.to = value.value;
          }
          break;
        case 'to':
          // backward-compat alias
          if (value.type === 'Literal' && typeof value.value === 'number') {
            result.to ??= value.value;
          }
          break;
        case 'gaps':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            result.gaps = value.value;
          }
          break;
        case 'fill':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            result.fill = value.value;
          }
          break;
        case 'fill_limit':
          if (value.type === 'Literal' && typeof value.value === 'number') {
            result.fillLimit = value.value;
          }
          break;
        case 'lookahead':
          if (value.type === 'Literal' && typeof value.value === 'boolean') {
            result.lookahead = value.value;
          }
          break;
      }
    }

    // CSV feeds resolve symbol/timeframe from the file's metadata, so only
    // adapter + file are required. All other adapters need symbol + timeframe.
    if (!provider) return null;
    const isCsvFile = provider === 'csv' && !!result.file;
    if (!isCsvFile && (!symbol || !timeframe)) return null;
    result.provider = provider;
    result.symbol = symbol ?? '';
    result.timeframe = timeframe ?? '';

    return result;
  }

  /**
   * The `type` declared by mode(), or null when the script declares no mode()
   * (which the runtime resolves to indicator mode). Read inline from the
   * declaration args so the parser does not depend on strategy-config.
   */
  private declaredModeType(modeDecl: AST.ModeDeclaration | null): 'backtest' | 'forwardtest' | 'live' | null {
    if (!modeDecl) return null;
    for (const arg of modeDecl.args) {
      if (arg.type !== 'PositionalArg' || arg.value.type !== 'ObjectLiteral') continue;
      for (const prop of arg.value.properties) {
        if (prop.key !== 'type') continue;
        if (prop.value.type === 'Literal' && typeof prop.value.value === 'string') {
          const m = prop.value.value.toLowerCase();
          if (m === 'backtest' || m === 'forwardtest' || m === 'live') return m;
        }
      }
    }
    return null;
  }

  /**
   * Read a string-list declaration field: either an array of string literals
   * (`["regime", "hurst"]`) or a comma-separated string (`"regime,hurst"`).
   * Returns null unless every element is a literal — a list the host cannot
   * resolve before execution is not a request it can make.
   */
  private literalStringList(value: AST.Expr): string[] | null {
    if (value.type === 'Literal' && typeof value.value === 'string') {
      const parts = value.value.split(',').map(s => s.trim()).filter(Boolean);
      return parts.length > 0 ? parts : null;
    }
    if (value.type === 'ArrayLiteral') {
      const out: string[] = [];
      for (const el of value.elements) {
        if (el.type !== 'Literal' || typeof el.value !== 'string') return null;
        out.push(el.value.trim());
      }
      return out.length > 0 ? out : null;
    }
    return null;
  }

  /**
   * Recognize `var <name> = data.request({ ... })` and lift it out of the body.
   *
   * Mirrors tryExtractDataLoadCall(): only literal-valued fields are read, because
   * a request whose parameters are not known before execution cannot be issued by
   * the host at all — and issuing it inside the bar loop would multiply into one
   * HTTP call per replayed bar per cycle. So an un-liftable call is a parse error,
   * not a runtime null.
   */
  private tryExtractDataRequestCall(stmt: AST.Statement): AST.DataRequestCall | null {
    if (stmt.type !== 'VariableDeclaration') return null;
    const init = stmt.initializer;
    if (init.type !== 'FunctionCall') return null;

    // Check callee is data.request
    const callee = init.callee;
    if (callee.type !== 'MemberAccess') return null;
    if (callee.property !== 'request') return null;
    if (callee.object.type !== 'Identifier' || callee.object.name !== 'data') return null;

    const NAME = 'data.request()';

    // Named args are rejected by the shared call-path guard before we get here;
    // the only accepted shape is one object literal.
    const onlyArg = init.args.length === 1 ? init.args[0] : undefined;
    if (!onlyArg || onlyArg.type !== 'PositionalArg' || onlyArg.value.type !== 'ObjectLiteral') {
      this.argErrors.push(
        `Parse error: ${NAME} expects a single object literal argument, e.g. ` +
        `${NAME}({ dataset: "signals", symbol: "ETHUSD" }).`
      );
      return null;
    }
    const objArg = onlyArg.value;

    let dataset: string | null = null;
    let symbol: string | null = null;
    const result: AST.DataRequestCall = {
      type: 'DataRequestCall',
      varName: stmt.name,
      dataset: '',
      symbol: '',
    };

    for (const prop of objArg.properties) {
      const value = prop.value;
      switch (prop.key) {
        case 'dataset':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            dataset = value.value;
          } else {
            this.argErrors.push(`Parse error: ${NAME} 'dataset' must be a string literal.`);
          }
          break;
        case 'symbol':
          // Must be literal: the whole point of lifting is that the host knows the
          // request before the first bar runs.
          if (value.type === 'Literal' && typeof value.value === 'string') {
            symbol = value.value;
          } else {
            this.argErrors.push(
              `Parse error: ${NAME} 'symbol' must be a string literal (not a variable or expression) — ` +
              `the request has to be resolvable before the bar loop executes.`
            );
          }
          break;
        case 'fields': {
          const list = this.literalStringList(value);
          if (!list) this.argErrors.push(`Parse error: ${NAME} 'fields' must be an array of string literals or a comma-separated string.`);
          else result.fields = list;
          break;
        }
        case 'required': {
          const list = this.literalStringList(value);
          if (!list) this.argErrors.push(`Parse error: ${NAME} 'required' must be an array of string literals or a comma-separated string.`);
          else result.required = list;
          break;
        }
        case 'interval':
          if (value.type === 'Literal' && typeof value.value === 'string') {
            result.interval = value.value;
          } else {
            this.argErrors.push(`Parse error: ${NAME} 'interval' must be a string literal.`);
          }
          break;
        case 'allow_stale':
        case 'max_age': {
          if (value.type === 'Literal' && typeof value.value === 'number' && isFinite(value.value) && value.value >= 0) {
            if (prop.key === 'allow_stale') result.allowStale = value.value;
            else result.maxAge = value.value;
          } else {
            this.argErrors.push(`Parse error: ${NAME} '${prop.key}' must be a non-negative number of seconds.`);
          }
          break;
        }
        default:
          // Unknown keys are refused rather than ignored: a typo in a field name
          // would otherwise silently narrow the projection the strategy gates on.
          this.argErrors.push(
            `Parse error: ${NAME} does not accept '${prop.key}'. ` +
            `Supported: dataset, symbol, fields, interval, allow_stale, max_age, required.`
          );
      }
    }

    if (!dataset) {
      this.argErrors.push(`Parse error: ${NAME} requires a 'dataset' field. Supported datasets: ${DATA_REQUEST_DATASETS.join(', ')}.`);
      return null;
    }
    if (!DATA_REQUEST_DATASETS.includes(dataset as (typeof DATA_REQUEST_DATASETS)[number])) {
      this.argErrors.push(
        `Parse error: ${NAME} unknown dataset "${dataset}". Supported datasets: ${DATA_REQUEST_DATASETS.join(', ')}.`
      );
      return null;
    }
    if (!symbol) {
      this.argErrors.push(`Parse error: ${NAME} requires a literal 'symbol' field (the broker instrument, e.g. "ETHUSD").`);
      return null;
    }
    result.dataset = dataset;
    result.symbol = symbol;

    return result;
  }

  private buildParser(): void {
    // Single top-level rule registered via RULE; all other methods are direct calls.
  }
}

// ── Singleton & Export ───────────────────────────────────────────────────────

const parserInstance = new QuantScriptParser();

export function parse(source: string): { ast: AST.ScriptRoot | null; errors: string[]; warnings: string[] } {
  const { tokens, errors: lexErrors } = tokenize(source);

  if (lexErrors.length > 0) {
    return {
      ast: null,
      errors: lexErrors.map(e => `Lexer error at line ${e.line}: ${e.message}`),
      warnings: [],
    };
  }

  parserInstance.input = tokens;
  parserInstance.argErrors = [];
  parserInstance.deprecationWarnings = [];
  const ast = parserInstance.script();

  const parseErrors = parserInstance.errors;
  const argErrors = parserInstance.argErrors;
  const warnings = parserInstance.deprecationWarnings;

  // mode() does not accept positional arguments — reject with a clear error.
  // A single object-literal positional (mode({ type: "..." })) is allowed;
  // only bare positional values like mode("backtest") are rejected.
  if (ast?.modeDecl) {
    for (const arg of ast.modeDecl.args) {
      if (arg.type === 'PositionalArg' && arg.value.type !== 'ObjectLiteral') {
        argErrors.push(
          `Parse error: mode() does not accept positional arguments. Use object syntax: mode({ type: "backtest" })`
        );
        break;
      }
    }
  }

  if (parseErrors.length > 0 || argErrors.length > 0) {
    return {
      ast,
      errors: [
        ...parseErrors.map(e => {
          const loc = e.token ? `line ${e.token.startLine}:${e.token.startColumn}` : 'unknown';
          return `Parse error at ${loc}: ${e.message}`;
        }),
        ...argErrors,
      ],
      warnings,
    };
  }

  return { ast, errors: [], warnings };
}
