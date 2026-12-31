// ── CLI run1 --from/--to month-format hint ─────────────────────────────────
// qsto.mjs ports take --from 2025-01 / --to 2025-03 (YYYY-MM), while run1 takes
// Unix seconds. Copying a port's range into run1 used to fail with a bare
// "expected integer Unix seconds"; the error now names the equivalent seconds.

import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const langDir = path.resolve(testDir, '..');
const fixtureDir = path.resolve(testDir, '../../../temp/cli-window-month-hint-test');
const scriptPath = path.join(fixtureDir, 'noop.qs');

async function runCli(extraArgs: string[]): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      ['--import', 'tsx', 'src/cli/index.ts', 'run1', scriptPath, '--log-level', 'error', '--jsonl-none', ...extraArgs],
      { cwd: langDir, timeout: 120_000 },
    );
    return { code: 0, output: stdout + stderr };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

describe('CLI run1 --from/--to YYYY-MM error hint', () => {
  it('names the equivalent Unix seconds when given YYYY-MM', async () => {
    fs.mkdirSync(fixtureDir, { recursive: true });
    fs.writeFileSync(scriptPath, 'mode({ type: "backtest" });\n');

    const from = await runCli(['--from', '2025-01']);
    expect(from.code).toBe(2);
    expect(from.output).toContain('Invalid --from value "2025-01"');
    expect(from.output).toContain('1735689600');

    const to = await runCli(['--to', '2025-03']);
    expect(to.code).toBe(2);
    expect(to.output).toContain('Invalid --to value "2025-03"');
    expect(to.output).toContain('1743465599');
  });

  it('keeps the YYYY-MM-DD hint', async () => {
    fs.mkdirSync(fixtureDir, { recursive: true });
    fs.writeFileSync(scriptPath, 'mode({ type: "backtest" });\n');

    const from = await runCli(['--from', '2025-01-01']);
    expect(from.code).toBe(2);
    expect(from.output).toContain('did you mean 1735689600?');
  });
});

describe('CLI run1 --snapshot-freq validation', () => {
  it.each([['bar'], []])('rejects an invalid or missing snapshot frequency (%s)', async (...values) => {
    const flags = values.filter((value): value is string => typeof value === 'string');
    const result = await runCli(['--snapshot-freq', ...flags]);
    expect(result.code).toBe(2);
    expect(result.output).toContain('Invalid --snapshot-freq: expected daily or monthly.');
  });
});
