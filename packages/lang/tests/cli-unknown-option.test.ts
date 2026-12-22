// ── CLI run1 unknown-option rejection ───────────────────────────────────────
// Known flags are stripped from the argv by exact name, so a misspelt option
// (--fromm, --timefrm, ...) used to fall through to cleanArgs and be ignored:
// the run succeeded with the default window / data. run1 now fails fast.

import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const langDir = path.resolve(testDir, '..');
const fixtureDir = path.resolve(testDir, '../../../temp/cli-unknown-option-test');
const scriptPath = path.join(fixtureDir, 'noop.qs');

function writeFixture(): void {
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.writeFileSync(scriptPath, 'mode({ type: "backtest" });\n');
}

async function runCli(extraArgs: string[]): Promise<{ code: number; output: string }> {
  writeFixture();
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

describe('CLI run1 rejects unknown options', () => {
  it('fails on a misspelt --from instead of silently running with the default window', async () => {
    const res = await runCli(['--fromm', '1735689600', '--to', '1735689600']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Unknown option "--fromm"');
    expect(res.output).toContain('quantscript run1 --help');
  });

  it('fails on a misspelt --timeframe', async () => {
    const res = await runCli(['--timefrm', '15m']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Unknown option "--timefrm"');
  });

  it('still accepts known options', async () => {
    const res = await runCli(['--from', '1735689600', '--to', '1743465599', '--symbol', 'XAUUSD', '--timeframe', '15m']);
    // The noop script has no data feed, so the run fails later — but not as an unknown option.
    expect(res.output).not.toContain('Unknown option');
    expect(res.code).not.toBe(2);
  });
});
