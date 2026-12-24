import { parse, extractDataConfig } from '@quantscript/lang';

/** The parts of the script's first candles() declaration that labs acts on. */
export interface DeclaredCandles {
  symbol?: string;
  timeframe?: string;
  bars?: number;
  from?: number;
  to?: number;
  provider?: string;
  multiple: boolean;
}

/**
 * Read the script's first candles() declaration (the same first-wins rule the
 * CLI applies via extractDataConfig). Returns null when the code does not parse
 * or declares no candles() — the toolbar then owns the instrument selection.
 */
export function extractDeclaredCandles(code: string): DeclaredCandles | null {
  try {
    const parsed = parse(code);
    if (parsed.errors.length > 0 || !parsed.ast) return null;
    const decls = parsed.ast.candlesDecls ?? [];
    if (decls.length === 0) return null;
    const cfg = extractDataConfig(decls);
    return {
      symbol: cfg.symbol,
      timeframe: cfg.timeframe,
      bars: cfg.bars,
      from: cfg.from,
      to: cfg.to,
      provider: cfg.provider,
      multiple: decls.length > 1,
    };
  } catch {
    return null;
  }
}