import { describe, it, expect } from 'vitest';
import { tokenize } from '../src/lexer.ts';
import * as T from '../src/lexer.ts';

describe('QuantScript Lexer', () => {
  it('tokenizes a simple mode declaration', () => {
    const { tokens, errors } = tokenize('mode("indicator");');
    expect(errors).toHaveLength(0);
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens[0].tokenType).toBe(T.ModeKw);
  });

  it('tokenizes keywords correctly', () => {
    const { tokens } = tokenize('const let function return if else for while break continue');
    const types = tokens.map(t => t.tokenType);
    expect(types).toEqual([
      T.ConstKw, T.LetKw, T.FunctionKw, T.ReturnKw,
      T.IfKw, T.ElseKw, T.ForKw, T.WhileKw, T.BreakKw, T.ContinueKw,
    ]);
  });

  it('tokenizes new keywords: null, mode, of', () => {
    const { tokens } = tokenize('null mode of');
    expect(tokens[0].tokenType).toBe(T.NullKw);
    expect(tokens[1].tokenType).toBe(T.ModeKw);
    expect(tokens[2].tokenType).toBe(T.OfKw);
  });

  it('tokenizes literals', () => {
    const { tokens } = tokenize('42 3.14 "hello" true false');
    expect(tokens[0].tokenType).toBe(T.IntegerLiteral);
    expect(tokens[0].image).toBe('42');
    expect(tokens[1].tokenType).toBe(T.FloatLiteral);
    expect(tokens[2].tokenType).toBe(T.StringLiteral);
    expect(tokens[3].tokenType).toBe(T.TrueKw);
    expect(tokens[4].tokenType).toBe(T.FalseKw);
  });

  it('tokenizes operators', () => {
    const { tokens } = tokenize('+ - * / % ** == != >= <= && || !');
    expect(tokens[0].tokenType).toBe(T.Plus);
    expect(tokens[1].tokenType).toBe(T.Minus);
    expect(tokens[2].tokenType).toBe(T.Star);
    expect(tokens[3].tokenType).toBe(T.Slash);
    expect(tokens[4].tokenType).toBe(T.Percent);
    expect(tokens[5].tokenType).toBe(T.Power);
    expect(tokens[6].tokenType).toBe(T.EqualEqual);
    expect(tokens[7].tokenType).toBe(T.NotEqual);
    expect(tokens[8].tokenType).toBe(T.GreaterEqual);
    expect(tokens[9].tokenType).toBe(T.LessEqual);
    expect(tokens[10].tokenType).toBe(T.And);
    expect(tokens[11].tokenType).toBe(T.Or);
    expect(tokens[12].tokenType).toBe(T.Not);
  });

  it('tokenizes strict equality operators === and !==', () => {
    const { tokens } = tokenize('=== !==');
    expect(tokens[0].tokenType).toBe(T.StrictEqual);
    expect(tokens[1].tokenType).toBe(T.StrictNotEqual);
  });

  it('tokenizes optional chaining and nullish coalescing', () => {
    const { tokens } = tokenize('?. ??');
    expect(tokens[0].tokenType).toBe(T.OptionalChain);
    expect(tokens[1].tokenType).toBe(T.NullishCoalesce);
  });

  it('tokenizes template literals', () => {
    const { tokens } = tokenize('`hello ${name}`');
    expect(tokens[0].tokenType).toBe(T.TemplateLiteral);
  });

  it('tokenizes compound assignment operators', () => {
    const { tokens } = tokenize('+= -= *= /=');
    expect(tokens[0].tokenType).toBe(T.PlusAssign);
    expect(tokens[1].tokenType).toBe(T.MinusAssign);
    expect(tokens[2].tokenType).toBe(T.StarAssign);
    expect(tokens[3].tokenType).toBe(T.SlashAssign);
  });

  it('tokenizes fat arrow', () => {
    const { tokens } = tokenize('=>');
    expect(tokens[0].tokenType).toBe(T.FatArrow);
  });

  it('tokenizes identifiers and keywords separately', () => {
    const { tokens } = tokenize('myVar const x');
    expect(tokens[0].tokenType).toBe(T.Identifier);
    expect(tokens[0].image).toBe('myVar');
    expect(tokens[1].tokenType).toBe(T.ConstKw);
    expect(tokens[2].tokenType).toBe(T.Identifier);
  });

  it('skips comments', () => {
    const { tokens, errors } = tokenize('// this is a comment\nconst x = 1;');
    expect(errors).toHaveLength(0);
    expect(tokens[0].tokenType).toBe(T.ConstKw);
  });

  it('skips block comments', () => {
    const { tokens, errors } = tokenize('/* block */ const x = 1;');
    expect(errors).toHaveLength(0);
    expect(tokens[0].tokenType).toBe(T.ConstKw);
  });

  it('strips a UTF-8 BOM before tokenizing', () => {
    const { tokens, errors } = tokenize('\uFEFFconst x = 1;');
    expect(errors).toHaveLength(0);
    expect(tokens[0].tokenType).toBe(T.ConstKw);
    expect(tokens[0].startOffset).toBe(0);
  });

  it('does NOT have na or state keywords', () => {
    const { tokens } = tokenize('na state');
    // na and state should be identifiers, not keywords
    expect(tokens[0].tokenType).toBe(T.Identifier);
    expect(tokens[0].image).toBe('na');
    expect(tokens[1].tokenType).toBe(T.Identifier);
    expect(tokens[1].image).toBe('state');
  });

  it('tokenizes a complete script', () => {
    const source = `
      mode("indicator", "SMA");
      const len = 14;
      event.onCandle((frame) => {
        let smaVal = ta.sma(frame.close, len);
        chart.plot(smaVal, "SMA");
      });
    `;
    const { tokens, errors } = tokenize(source);
    expect(errors).toHaveLength(0);
    expect(tokens.length).toBeGreaterThan(10);
  });
});
