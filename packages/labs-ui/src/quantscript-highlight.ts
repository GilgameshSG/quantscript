// ── QuantScript Playground — CodeMirror Language Extension ─────────────
// StreamLanguage tokenizer for QuantScript syntax highlighting.

import { StreamLanguage } from '@codemirror/language';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else',
  'for', 'while', 'break', 'continue', 'of', 'indicator', 'strategy', 'data',
  'switch', 'case', 'default',
]);

const BUILTINS_RE = /^(ta|math|chart|str|array|console|df|frame|strategy|input)\./;

const LITERALS = new Set(['true', 'false']);
const NULL_LITERAL = 'null';

interface QSStreamState {
  inString: string | null; // quote char if inside string
  inComment: boolean;
}

const quantScriptLanguage = StreamLanguage.define<QSStreamState>({
  name: 'quantscript',

  startState(): QSStreamState {
    return { inString: null, inComment: false };
  },

  token(stream, state): string | null {
    // Continue multi-line string (not supported in QS, but handle gracefully)
    if (state.inString) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === state.inString) {
          state.inString = null;
          return 'string';
        }
        if (ch === '\\') stream.next();
      }
      return 'string';
    }

    // Skip whitespace
    if (stream.eatSpace()) return null;

    // Line comment
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'lineComment';
    }

    // Strings
    const ch = stream.peek();
    if (ch === '"' || ch === "'") {
      const quote = stream.next()!;
      while (!stream.eol()) {
        const c = stream.next();
        if (c === quote) return 'string';
        if (c === '\\') stream.next();
      }
      state.inString = quote;
      return 'string';
    }

    // Numbers
    if (stream.match(/^\d+(\.\d+)?/)) {
      return 'number';
    }

    // Identifiers & keywords
    if (stream.match(/^[a-zA-Z_]\w*/)) {
      const word = stream.current();

      if (KEYWORDS.has(word)) return 'keyword';
      if (LITERALS.has(word)) return 'bool';
      if (word === NULL_LITERAL) return 'null';

      // Check for builtin namespace prefix (look back)
      // Since StreamLanguage processes left-to-right, we check if the
      // current word starts with a known builtin namespace
      if (BUILTINS_RE.test(word + '.')) return 'builtin';

      // Check if next char is '(' → function call
      if (stream.peek() === '(') return 'function';

      return 'variableName';
    }

    // Operators
    if (stream.match(/^[+\-*/%=<>!&|^~?:]+/)) {
      return 'operator';
    }

    // Punctuation
    if (stream.match(/^[{}()\[\],;.]/)) {
      return 'punctuation';
    }

    // Fallback: consume one character
    stream.next();
    return null;
  },

  languageData: {
    commentTokens: { line: '//' },
    closeBrackets: { brackets: ['(', '[', '{', '"', "'"] },
  },
});

// ── Highlight Style ───────────────────────────────────────────────────

const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#C678DD' },
  { tag: tags.string, color: '#98C379' },
  { tag: tags.number, color: '#D19A66' },
  { tag: tags.lineComment, color: '#5C6370', fontStyle: 'italic' },
  { tag: tags.function(tags.variableName), color: '#61AFEF' },
  { tag: tags.operator, color: '#56B6C2' },
  { tag: tags.punctuation, color: '#ABB2BF' },
  { tag: tags.bool, color: '#D19A66' },
  { tag: tags.null, color: '#D19A66' },
  { tag: tags.variableName, color: '#E06C75' },
  { tag: tags.standard(tags.variableName), color: '#61AFEF' },
]);

export const quantScriptExtensions = [
  quantScriptLanguage,
  syntaxHighlighting(highlightStyle),
];
