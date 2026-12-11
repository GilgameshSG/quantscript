// ── QuantScript — Lexer (Chevrotain) ──────────────────────────────────────────
// JS-style syntax: semicolons, curly braces, const/let, no indentation semantics.

import { createToken, Lexer, type TokenType, type ILexingError } from 'chevrotain';

// ── Token Categories ─────────────────────────────────────────────────────────

export const Operator = createToken({ name: 'Operator', pattern: Lexer.NA });
export const Keyword = createToken({ name: 'Keyword', pattern: Lexer.NA });
export const LiteralToken = createToken({ name: 'Literal', pattern: Lexer.NA });

// ── Whitespace & Comments (skipped) ──────────────────────────────────────────

export const WhiteSpace = createToken({
  name: 'WhiteSpace', pattern: /[ \t]+/, group: Lexer.SKIPPED,
});
export const LineComment = createToken({
  name: 'LineComment', pattern: /\/\/.*/, group: Lexer.SKIPPED,
});
export const BlockComment = createToken({
  name: 'BlockComment', pattern: /\/\*[\s\S]*?\*\//, group: Lexer.SKIPPED,
});
export const Newline = createToken({
  name: 'Newline', pattern: /\n|\r\n/, group: Lexer.SKIPPED, line_breaks: true,
});

// ── Literals ─────────────────────────────────────────────────────────────────

export const FloatLiteral = createToken({
  name: 'FloatLiteral', pattern: /\d+\.\d+([eE][+-]?\d+)?/, categories: [LiteralToken],
});
export const IntegerLiteral = createToken({
  name: 'IntegerLiteral', pattern: /\d+/, categories: [LiteralToken],
});
export const StringLiteral = createToken({
  name: 'StringLiteral',
  pattern: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/,
  categories: [LiteralToken],
});
export const TemplateLiteral = createToken({
  name: 'TemplateLiteral',
  pattern: /`(?:[^`\\]|\\.)*`/,
  categories: [LiteralToken],
});

// ── Multi-char Operators (longest match first) ──────────────────────────────

export const Power = createToken({ name: 'Power', pattern: /\*\*/, categories: [Operator] });
export const Increment = createToken({ name: 'Increment', pattern: /\+\+/, categories: [Operator] });
export const Decrement = createToken({ name: 'Decrement', pattern: /--/, categories: [Operator] });
export const PlusAssign = createToken({ name: 'PlusAssign', pattern: /\+=/, categories: [Operator] });
export const MinusAssign = createToken({ name: 'MinusAssign', pattern: /-=/, categories: [Operator] });
export const StarAssign = createToken({ name: 'StarAssign', pattern: /\*=/, categories: [Operator] });
export const SlashAssign = createToken({ name: 'SlashAssign', pattern: /\/=/, categories: [Operator] });
export const StrictEqual = createToken({ name: 'StrictEqual', pattern: /===/, categories: [Operator] });
export const StrictNotEqual = createToken({ name: 'StrictNotEqual', pattern: /!==/, categories: [Operator] });
export const EqualEqual = createToken({ name: 'EqualEqual', pattern: /==/, categories: [Operator] });
export const NotEqual = createToken({ name: 'NotEqual', pattern: /!=/, categories: [Operator] });
export const GreaterEqual = createToken({ name: 'GreaterEqual', pattern: />=/, categories: [Operator] });
export const LessEqual = createToken({ name: 'LessEqual', pattern: /<=/, categories: [Operator] });
export const And = createToken({ name: 'And', pattern: /&&/, categories: [Operator] });
export const Or = createToken({ name: 'Or', pattern: /\|\|/, categories: [Operator] });
export const NullishCoalesce = createToken({ name: 'NullishCoalesce', pattern: /\?\?/, categories: [Operator] });
export const OptionalChain = createToken({ name: 'OptionalChain', pattern: /\?\./, categories: [Operator] });
export const FatArrow = createToken({ name: 'FatArrow', pattern: /=>/, categories: [Operator] });

// ── Single-char Operators ────────────────────────────────────────────────────

export const Plus = createToken({ name: 'Plus', pattern: /\+/, categories: [Operator] });
export const Minus = createToken({ name: 'Minus', pattern: /-/, categories: [Operator] });
export const Star = createToken({ name: 'Star', pattern: /\*/, categories: [Operator] });
export const Slash = createToken({ name: 'Slash', pattern: /\//, categories: [Operator] });
export const Percent = createToken({ name: 'Percent', pattern: /%/, categories: [Operator] });
export const Assign = createToken({ name: 'Assign', pattern: /=/, categories: [Operator] });
export const GreaterThan = createToken({ name: 'GreaterThan', pattern: />/, categories: [Operator] });
export const LessThan = createToken({ name: 'LessThan', pattern: /</, categories: [Operator] });
export const Not = createToken({ name: 'Not', pattern: /!/, categories: [Operator] });

// ── Delimiters ───────────────────────────────────────────────────────────────

export const LParen = createToken({ name: 'LParen', pattern: /\(/ });
export const RParen = createToken({ name: 'RParen', pattern: /\)/ });
export const LBrace = createToken({ name: 'LBrace', pattern: /\{/ });
export const RBrace = createToken({ name: 'RBrace', pattern: /\}/ });
export const LBracket = createToken({ name: 'LBracket', pattern: /\[/ });
export const RBracket = createToken({ name: 'RBracket', pattern: /\]/ });
export const Semicolon = createToken({ name: 'Semicolon', pattern: /;/ });
export const Comma = createToken({ name: 'Comma', pattern: /,/ });
export const Dot = createToken({ name: 'Dot', pattern: /\./ });
export const Colon = createToken({ name: 'Colon', pattern: /:/ });
export const QuestionMark = createToken({ name: 'QuestionMark', pattern: /\?/ });

// ── Keywords (must come before Identifier) ───────────────────────────────────

const WB = '(?![a-zA-Z0-9_])'; // word boundary suffix

export const ConstKw = createToken({ name: 'ConstKw', pattern: new RegExp(`const${WB}`), categories: [Keyword] });
export const LetKw = createToken({ name: 'LetKw', pattern: new RegExp(`let${WB}`), categories: [Keyword] });
export const FunctionKw = createToken({ name: 'FunctionKw', pattern: new RegExp(`function${WB}`), categories: [Keyword] });
export const ReturnKw = createToken({ name: 'ReturnKw', pattern: new RegExp(`return${WB}`), categories: [Keyword] });
export const IfKw = createToken({ name: 'IfKw', pattern: new RegExp(`if${WB}`), categories: [Keyword] });
export const ElseKw = createToken({ name: 'ElseKw', pattern: new RegExp(`else${WB}`), categories: [Keyword] });
export const ForKw = createToken({ name: 'ForKw', pattern: new RegExp(`for${WB}`), categories: [Keyword] });
export const WhileKw = createToken({ name: 'WhileKw', pattern: new RegExp(`while${WB}`), categories: [Keyword] });
export const BreakKw = createToken({ name: 'BreakKw', pattern: new RegExp(`break${WB}`), categories: [Keyword] });
export const ContinueKw = createToken({ name: 'ContinueKw', pattern: new RegExp(`continue${WB}`), categories: [Keyword] });
export const TrueKw = createToken({ name: 'TrueKw', pattern: new RegExp(`true${WB}`), categories: [Keyword] });
export const FalseKw = createToken({ name: 'FalseKw', pattern: new RegExp(`false${WB}`), categories: [Keyword] });
export const NullKw = createToken({ name: 'NullKw', pattern: new RegExp(`null${WB}`), categories: [Keyword] });
export const ModeKw = createToken({ name: 'ModeKw', pattern: new RegExp(`mode${WB}`), categories: [Keyword] });
export const OfKw = createToken({ name: 'OfKw', pattern: new RegExp(`of${WB}`), categories: [Keyword] });
export const VarKw = createToken({ name: 'VarKw', pattern: new RegExp(`var${WB}`), categories: [Keyword] });
export const CandlesKw = createToken({ name: 'CandlesKw', pattern: new RegExp(`candles${WB}`), categories: [Keyword] });
export const TicksKw = createToken({ name: 'TicksKw', pattern: new RegExp(`ticks${WB}`), categories: [Keyword] });
export const BrokerKw = createToken({ name: 'BrokerKw', pattern: new RegExp(`broker${WB}`), categories: [Keyword] });
export const RiskKw = createToken({ name: 'RiskKw', pattern: new RegExp(`risk${WB}`), categories: [Keyword] });
export const SwitchKw = createToken({ name: 'SwitchKw', pattern: new RegExp(`switch${WB}`), categories: [Keyword] });
export const CaseKw = createToken({ name: 'CaseKw', pattern: new RegExp(`case${WB}`), categories: [Keyword] });
export const DefaultKw = createToken({ name: 'DefaultKw', pattern: new RegExp(`default${WB}`), categories: [Keyword] });

// ── Identifier (catch-all, must be last) ─────────────────────────────────────

export const Identifier = createToken({
  name: 'Identifier', pattern: /[a-zA-Z_][a-zA-Z0-9_]*/,
});

// ── Token List (order matters!) ──────────────────────────────────────────────

export const allTokens: TokenType[] = [
  // Skipped
  WhiteSpace, LineComment, BlockComment, Newline,

  // Literals (longest match first)
  FloatLiteral, IntegerLiteral, StringLiteral, TemplateLiteral,

  // Multi-char operators (longest match first)
  Power, Increment, Decrement, PlusAssign, MinusAssign, StarAssign, SlashAssign,
  StrictEqual, StrictNotEqual, EqualEqual, NotEqual,
  GreaterEqual, LessEqual, And, Or, NullishCoalesce, OptionalChain, FatArrow,

  // Single-char operators & delimiters
  Plus, Minus, Star, Slash, Percent,
  Assign, GreaterThan, LessThan, Not,
  LParen, RParen, LBrace, RBrace, LBracket, RBracket,
  Semicolon, Comma, Dot, Colon, QuestionMark,

  // Keywords (before Identifier)
  ConstKw, LetKw, FunctionKw, ReturnKw,
  IfKw, ElseKw, ForKw, WhileKw, BreakKw, ContinueKw,
  CandlesKw, TicksKw, BrokerKw, RiskKw,
  TrueKw, FalseKw, NullKw, ModeKw, OfKw, VarKw,
  SwitchKw, CaseKw, DefaultKw,

  // Identifier (catch-all)
  Identifier,
];

// ── Lexer Instance ───────────────────────────────────────────────────────────

export const QuantScriptLexer = new Lexer(allTokens, {
  ensureOptimizations: false,
  positionTracking: 'full',
});

export interface TokenizeResult {
  tokens: import('chevrotain').IToken[];
  errors: ILexingError[];
}

export function tokenize(source: string): TokenizeResult {
  // Strip a UTF-8 BOM — Windows editors (Notepad, PowerShell 5.1) write one by
  // default and Chevrotain has no token for U+FEFF.
  if (source.charCodeAt(0) === 0xFEFF) source = source.slice(1);
  const result = QuantScriptLexer.tokenize(source);
  return { tokens: result.tokens, errors: result.errors };
}
