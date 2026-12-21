import { describe, it, expect } from 'vitest';
import { parse } from '../src/parser.ts';

describe('missing expression (#95)', () => {
  it.each(['const x = ;', 'const x =', 'let x = ;', 'x = ;', 'const x = 1 + ;', 'const x = 1 +'])(
    'reports a parse error for %s', (source) => {
      expect(parse(source).errors.join(' ')).toMatch(/expected (an )?expression/i);
    },
  );

  it('reports the location and resets diagnostics for the next script', () => {
    expect(parse('const x = 1;\nconst y = ;').errors[0]).toContain('line 2:11');
    expect(parse('const x = null; const y = "";').errors).toEqual([]);
  });
});

describe('QuantScript Parser', () => {
  it('parses script with no declarations', () => {
    const { ast, errors } = parse('const x = 42;');
    expect(errors).toHaveLength(0);
    expect(ast).not.toBeNull();
    expect(ast!.modeDecl).toBeNull();
  });

  it('parses strategy() as a function call (no longer a keyword)', () => {
    const { ast, errors } = parse('strategy("MyStrategy");');
    expect(errors).toHaveLength(0);
    // strategy is now a regular identifier — this is an ExpressionStatement with a FunctionCall
    expect(ast!.body).toHaveLength(1);
    expect(ast!.body[0].type).toBe('ExpressionStatement');
  });

  it('parses const declaration', () => {
    const { ast, errors } = parse('const x = 42;');
    expect(errors).toHaveLength(0);
    const body = ast!.body;
    expect(body.length).toBe(1);
    expect(body[0].type).toBe('VariableDeclaration');
    if (body[0].type === 'VariableDeclaration') {
      expect(body[0].kind).toBe('const');
      expect(body[0].name).toBe('x');
    }
  });

  it('parses let declaration', () => {
    const { ast, errors } = parse('let y = 3.14;');
    expect(errors).toHaveLength(0);
    const body = ast!.body;
    expect(body[0].type).toBe('VariableDeclaration');
    if (body[0].type === 'VariableDeclaration') {
      expect(body[0].kind).toBe('let');
    }
  });

  it('parses null literal', () => {
    const { ast, errors } = parse('let x = null;');
    expect(errors).toHaveLength(0);
    const body = ast!.body;
    expect(body[0].type).toBe('VariableDeclaration');
    if (body[0].type === 'VariableDeclaration') {
      const init = body[0].initializer;
      expect(init.type).toBe('Literal');
      if (init.type === 'Literal') {
        expect(init.literalType).toBe('null');
        expect(init.value).toBeNull();
      }
    }
  });

  it('parses if/else statement', () => {
    const source = `
      if (true) {
        let x = 1;
      } else {
        let y = 2;
      }`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('IfStatement');
  });

  it('parses C-style for loop', () => {
    const source = `
      for (let i = 0; i < 10; i += 1) {
        let x = i;
      }`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('ForStatement');
  });

  it('parses for...of loop', () => {
    const source = `
      for (const x of myArray) {
        let y = x;
      }`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('ForOfStatement');
    if (ast!.body[0].type === 'ForOfStatement') {
      expect(ast!.body[0].variable).toBe('x');
    }
  });

  it('parses while loop', () => {
    const source = `
      while (true) {
        break;
      }`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('WhileStatement');
  });

  it('parses function declaration', () => {
    const source = `
      function add(a, b) {
        return a + b;
      }`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('FunctionDeclaration');
  });

  it('parses ternary expression', () => {
    const source = `let x = true ? 1 : 0;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('parses member access', () => {
    const source = `let v = frame.close;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('parses series historical access with [n]', () => {
    const source = `let prev = frame.close[1];`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('parses named arguments with colon syntax', () => {
    const source = `let v = ta.sma(frame.close, {length: 14});`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('parses object literal', () => {
    const source = `let obj = {x: 1, y: 2};`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('parses assignment and compound assignment', () => {
    const source = `let x = 1; x = 2; x += 3;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body.length).toBe(3);
    expect(ast!.body[0].type).toBe('VariableDeclaration');
    expect(ast!.body[1].type).toBe('Assignment');
    expect(ast!.body[2].type).toBe('CompoundAssignment');
  });

  it('parses strict equality operators === and !==', () => {
    const source = `let a = 1 === 1; let b = 1 !== 2;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body.length).toBe(2);
  });

  it('parses nullish coalescing ??', () => {
    const source = `let x = null ?? 42;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('VariableDeclaration');
    if (ast!.body[0].type === 'VariableDeclaration') {
      expect(ast!.body[0].initializer.type).toBe('NullishCoalesce');
    }
  });

  it('parses mode declaration', () => {
    const source = `mode({ type: "live" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.modeDecl).not.toBeNull();
    expect(ast!.modeDecl!.type).toBe('ModeDeclaration');
    // Object arg should contain type field
    const firstArg = ast!.modeDecl!.args[0];
    expect(firstArg.type).toBe('PositionalArg');
    if (firstArg.type === 'PositionalArg' && firstArg.value.type === 'ObjectLiteral') {
      const typeProp = firstArg.value.properties.find(p => p.key === 'type');
      expect(typeProp).toBeDefined();
      if (typeProp && typeProp.value.type === 'Literal') {
        expect(typeProp.value.value).toBe('live');
      }
    }
  });

  it('parses arrow function with expression body', () => {
    const source = `const add = (a, b) => a + b;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.body[0].type).toBe('VariableDeclaration');
    if (ast!.body[0].type === 'VariableDeclaration') {
      expect(ast!.body[0].initializer.type).toBe('ArrowFunction');
    }
  });

  it('parses arrow function with block body', () => {
    const source = `
      const fn = (x) => {
        let y = x * 2;
        return y;
      };`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    if (ast!.body[0].type === 'VariableDeclaration') {
      const init = ast!.body[0].initializer;
      expect(init.type).toBe('ArrowFunction');
      if (init.type === 'ArrowFunction') {
        expect(Array.isArray(init.body)).toBe(true);
      }
    }
  });

  it('parses destructuring assignment', () => {
    const { ast, errors } = parse('let [a, b, c] = foo();');
    expect(errors).toHaveLength(0);
    const decl = ast!.body[0];
    expect(decl.type).toBe('DestructuringDeclaration');
    if (decl.type === 'DestructuringDeclaration') {
      expect(decl.kind).toBe('let');
      expect(decl.names).toEqual(['a', 'b', 'c']);
    }
  });

  it('parses const destructuring', () => {
    const { ast, errors } = parse('const [x, y] = bar();');
    expect(errors).toHaveLength(0);
    const decl = ast!.body[0];
    expect(decl.type).toBe('DestructuringDeclaration');
    if (decl.type === 'DestructuringDeclaration') {
      expect(decl.kind).toBe('const');
      expect(decl.names).toEqual(['x', 'y']);
    }
  });

  it('parses logical operators && and ||', () => {
    const source = `let x = true && false || true;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  it('parses exponentiation (right-associative)', () => {
    const source = `let x = 2 ** 3 ** 2;`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
  });

  // ── candles() declaration tests ──────────────────────────────────────────

  it('parses candles() with all args', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "5m", bars: 120, adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.candlesDecls).toHaveLength(1);
    const d = ast!.candlesDecls[0];
    expect(d.type).toBe('CandlesDeclaration');
    // single object-literal positional arg
    expect(d.args).toHaveLength(1);
    expect(d.args[0].type).toBe('PositionalArg');
    if (d.args[0].type === 'PositionalArg') {
      expect(d.args[0].value.type).toBe('ObjectLiteral');
    }
  });

  it('parses candles() with symbol only', () => {
    const source = `candles("ETHUSD");`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.candlesDecls).toHaveLength(1);
    expect(ast!.candlesDecls[0].args).toHaveLength(1);
    expect(ast!.candlesDecls[0].args[0].type).toBe('PositionalArg');
  });

  it('parses multiple candles() declarations', () => {
    const source = `candles({ symbol: "BTCUSD", resolution: "1m" });
      candles({ symbol: "ETHUSD", resolution: "5m" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.candlesDecls).toHaveLength(2);
  });

  it('parses candles() after mode declaration', () => {
    const source = `mode({ type: "indicator" });
      candles({ symbol: "BTCUSD", resolution: "1h" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.candlesDecls).toHaveLength(1);
  });

  it('returns empty candlesDecls when no candles() is present', () => {
    const { ast, errors } = parse('const x = 42;');
    expect(errors).toHaveLength(0);
    expect(ast!.candlesDecls).toHaveLength(0);
  });

  it('parses candles() with from/to', () => {
    const source = `candles({ symbol: "BTCUSD", from: 1700000000, to: 1700100000 });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const obj = (ast!.candlesDecls[0].args[0] as any).value;
    const keys = obj.properties.map((p: any) => p.key);
    expect(keys).toEqual(['symbol', 'from', 'to']);
  });

  // ── quoted object-literal keys ───────────────────────────────────────────

  it('parses quoted keys containing dots (per-broker symbol map)', () => {
    const source = `candles({ symbol: "XAUUSD", symbols: { "demotrader.net": "XAUUSD", "mintmarkets.mu": "GOLD" } });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const obj = (ast!.candlesDecls[0].args[0] as any).value;
    const map = obj.properties.find((p: any) => p.key === 'symbols');
    expect(map.value.type).toBe('ObjectLiteral');
    expect(map.value.properties.map((p: any) => p.key)).toEqual(['demotrader.net', 'mintmarkets.mu']);
    expect(map.value.properties[1].value.value).toBe('GOLD');
  });

  it('unescapes quoted keys like string values', () => {
    const source = `candles({ symbols: { "a\\"b": "XAUUSD" } });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const obj = (ast!.candlesDecls[0].args[0] as any).value;
    const map = obj.properties.find((p: any) => p.key === 'symbols');
    expect(map.value.properties[0].key).toBe('a"b');
  });

  it('rejects a quoted key without a colon (no shorthand for strings)', () => {
    const source = `candles({ symbols: { "demotrader.net" } });`;
    const { errors } = parse(source);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('keeps identifier shorthand working alongside quoted keys', () => {
    const source = `candles({ symbol, symbols: { "demotrader.net": "BTCUSD" } });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    const obj = (ast!.candlesDecls[0].args[0] as any).value;
    expect(obj.properties[0].key).toBe('symbol');
    expect(obj.properties[0].value.type).toBe('Identifier');
  });

  // ── ticks() declaration tests ────────────────────────────────────────────

  it('parses ticks() with single symbol and adapter', () => {
    const source = `ticks({ symbol: "BTCUSD", adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.ticksDecls).toHaveLength(1);
    const d = ast!.ticksDecls[0];
    expect(d.type).toBe('TicksDeclaration');
    const obj = (d.args[0] as any).value;
    expect(obj.type).toBe('ObjectLiteral');
    expect(obj.properties.map((p: any) => p.key)).toEqual(['symbol', 'adapter']);
  });

  it('parses ticks() with array of symbols', () => {
    const source = `ticks({ symbols: ["BTCUSD", "ETHUSD", "XAUUSD"], adapter: "demotrader.net" });`;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.ticksDecls).toHaveLength(1);
    const obj = (ast!.ticksDecls[0].args[0] as any).value;
    const symbols = obj.properties.find((p: any) => p.key === 'symbols');
    expect(symbols.value.type).toBe('ArrayLiteral');
    expect(symbols.value.elements).toHaveLength(3);
  });

  it('parses ticks() alongside candles()', () => {
    const source = `
      candles({ symbol: "BTCUSD", resolution: "5m", bars: 200, adapter: "demotrader.net" });
      ticks({ symbols: ["BTCUSD", "ETHUSD"], adapter: "demotrader.net" });
    `;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.candlesDecls).toHaveLength(1);
    expect(ast!.ticksDecls).toHaveLength(1);
  });

  it('parses ticks() after mode declaration', () => {
    const source = `
      mode({ type: "forwardtest" });
      ticks({ symbol: "BTCUSD", adapter: "demotrader.net" });
    `;
    const { ast, errors } = parse(source);
    expect(errors).toHaveLength(0);
    expect(ast!.ticksDecls).toHaveLength(1);
  });

  it('rejects the named-arg spelling of ticks()', () => {
    const source = `ticks(symbol: "BTCUSD", provider: "demotrader.net");`;
    const { errors } = parse(source);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/ticks\(\) does not accept named-arg syntax \(got 'symbol:'\)/);
  });

  it('returns empty ticksDecls when no ticks() is present', () => {
    const { ast, errors } = parse('candles({ symbol: "BTCUSD", resolution: "1m" });');
    expect(errors).toHaveLength(0);
    expect(ast!.ticksDecls).toHaveLength(0);
  });
});

describe('named arguments are not part of the grammar', () => {
  it('rejects a named argument in a normal call at parse time with a hint', () => {
    const source = `const x = input.int(period: 14);`;
    const { errors } = parse(source);
    expect(errors.length).toBeGreaterThan(0);
    const msg = errors.join('\n');
    expect(msg).toContain("Named arguments are not supported in function calls (got 'period:')");
    expect(msg).toContain('Use positional arguments');
    expect(msg).toContain('Top-level declarations take an object literal too');
    expect(msg).toMatch(/Parse error at line 1:\d+/);
  });

  it('reports every named argument in one pass', () => {
    const source = `
      const a = ta.sma(source: close, period: 20);
      trade.buy(symbol: "BTCUSD", qty: 1);
    `;
    const { errors } = parse(source);
    const namedArgErrors = errors.filter(e => e.includes('Named arguments are not supported'));
    expect(namedArgErrors).toHaveLength(4);
    expect(namedArgErrors[0]).toContain("'source:'");
    expect(namedArgErrors[1]).toContain("'period:'");
    expect(namedArgErrors[2]).toContain("'symbol:'");
    expect(namedArgErrors[3]).toContain("'qty:'");
  });

  it('rejects named args in method calls on nested namespaces', () => {
    const { errors } = parse(`chart.plot(rsi, title: "RSI");`);
    expect(errors.some(e => e.includes("(got 'title:')"))).toBe(true);
  });

  it('rejects named args in broker/risk declarations alongside object-syntax candles', () => {
    const source = `
      mode({ type: "backtest" });
      candles({ symbol: "BTCUSD", resolution: "1h", bars: 500 });
      broker(name: "demotrader.net", account: "123", password: "pw", server: "demo");
      risk(maxDrawdown: 10);
      const fast = ta.sma(close, 10);
      trade.buy({ symbol: "BTCUSD", qty: 1 });
    `;
    const { errors } = parse(source);
    // One error for broker(), one for risk() — the object-syntax declarations and
    // the calls between them are untouched, and each declaration reads as one miss.
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/broker\(\) does not accept named-arg syntax \(got 'name:'\)/);
    expect(errors[1]).toMatch(/risk\(\) does not accept named-arg syntax \(got 'maxDrawdown:'\)/);
  });

  it('recovers and keeps the value as a positional arg in the AST', () => {
    const { ast, errors } = parse(`foo(x: 42);`);
    expect(errors.length).toBeGreaterThan(0);
    const stmt = ast!.body[0];
    expect(stmt.type).toBe('ExpressionStatement');
    if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'FunctionCall') {
      const args = stmt.expression.args;
      expect(args).toHaveLength(1);
      expect(args[0].type).toBe('PositionalArg');
      if (args[0].type === 'PositionalArg' && args[0].value.type === 'Literal') {
        expect(args[0].value.value).toBe(42);
      }
    }
  });
});
