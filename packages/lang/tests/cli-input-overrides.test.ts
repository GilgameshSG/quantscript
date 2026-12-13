// ── CLI run1 --input overrides — end-to-end ─────────────────────────────────
// Repeatable `--input name=value` lets a parameter sweep run a native .qs
// strategy without editing its source. Names may be input titles, including
// ones containing spaces.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const langDir = path.resolve(testDir, '..');
const fixtureDir = path.resolve(testDir, '../../../temp/cli-input-overrides-test');

const PRIMARY_CSV = `# symbol: BTCUSD
# timeframe: 1h
time,open,high,low,close,volume
1700000000,100,110,95,105,10
1700003600,105,115,100,110,11
1700007200,110,120,105,115,12
1700010800,115,125,110,120,13
1700014400,120,130,115,125,14
1700018000,125,135,120,130,15
`;

const INPUTS_SCRIPT = `candles({ adapter: "csv", file: "./BTCUSD_1h.csv" });
let length = input.int(10, "Fast Length", 1, 100);
let show = input.bool(false, "Show");
let label = input.string("a", "Label", ["a", "b"]);
event.onCandle((frame) => {
  chart.plot(frame.close, "Close");
});
`;

async function runCli(scriptPath: string, extraArgs: string[] = []): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      ['--import', 'tsx', 'src/cli/index.ts', 'run1', scriptPath, '--log-level', 'info', '--jsonl-none', ...extraArgs],
      { cwd: langDir, timeout: 120_000 },
    );
    return { code: 0, output: stdout + stderr };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

/** Extract and parse the `=== SUMMARY JSON ===` block. */
function summaryJson(output: string): { inputs: Record<string, unknown> } {
  const marker = '=== SUMMARY JSON ===';
  const idx = output.indexOf(marker);
  expect(idx).toBeGreaterThanOrEqual(0);
  const line = output.slice(idx + marker.length).split('\n').map(s => s.trim()).find(s => s.startsWith('{'));
  expect(line).toBeDefined();
  return JSON.parse(line!);
}

let scriptPath: string;

describe('CLI run1: --input overrides', () => {
  beforeAll(() => {
    fs.mkdirSync(fixtureDir, { recursive: true });
    fs.writeFileSync(path.join(fixtureDir, 'BTCUSD_1h.csv'), PRIMARY_CSV);
    scriptPath = path.join(fixtureDir, 'inputs.qs');
    fs.writeFileSync(scriptPath, INPUTS_SCRIPT);
  });

  afterAll(() => {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  it('prints declared defaults when no override is supplied', async () => {
    const { code, output } = await runCli(scriptPath, ['--summary-json']);
    expect(code).toBe(0);
    expect(output).toContain('Inputs: Fast Length=10,Show=false,Label=a');
    expect(summaryJson(output).inputs).toEqual({ 'Fast Length': 10, Show: false, Label: 'a' });
  }, 180_000);

  it('applies repeatable --input name=value overrides and reports effective values', async () => {
    const { code, output } = await runCli(scriptPath, [
      '--input', 'Fast Length=42',
      '--input', 'Show=true',
      '--input', 'Label=b',
      '--summary-json',
    ]);
    expect(code).toBe(0);
    expect(output).toContain('Inputs: Fast Length=42,Show=true,Label=b');
    expect(summaryJson(output).inputs).toEqual({ 'Fast Length': 42, Show: true, Label: 'b' });
  }, 180_000);

  it('reports the clamped value, not the raw override', async () => {
    const { code, output } = await runCli(scriptPath, ['--input', 'Fast Length=999']);
    expect(code).toBe(0);
    expect(output).toContain('Inputs: Fast Length=100,Show=false,Label=a');
  }, 180_000);

  it('fails the run on a value that does not match the declared type', async () => {
    const { code, output } = await runCli(scriptPath, ['--input', 'Fast Length=abc']);
    expect(code).toBe(1);
    expect(output).toContain('Invalid --input value "abc" for "Fast Length": expected an integer');
  }, 180_000);

  it('exits 2 and lists available inputs for an unknown name', async () => {
    const { code, output } = await runCli(scriptPath, ['--input', 'FastLength=42']);
    expect(code).toBe(2);
    expect(output).toContain('unknown --input name "FastLength"');
    expect(output).toContain('Available inputs: "Fast Length", "Show", "Label"');
  }, 180_000);
});
