// ── CLI run1 option value validation ────────────────────────────────────────
// A value flag that is present must carry a usable value. Unsupported, omitted
// or malformed values used to be dropped silently and the script default was
// kept (#202: --snapshot-freq bar ran as daily). run1 now exits 2 and names the
// expected vocabulary for every value-taking option.

import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileP = promisify(execFile);

const testDir = path.dirname(fileURLToPath(import.meta.url));
const langDir = path.resolve(testDir, '..');
const fixtureDir = path.resolve(testDir, '../../../temp/cli-option-validation-test');
const scriptPath = path.join(fixtureDir, 'noop.qs');

function writeFixture(): void {
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.writeFileSync(scriptPath, 'mode({ type: "backtest" });\n');
}

async function runCli(extraArgs: string[], env: Record<string, string> = {}): Promise<{ code: number; output: string }> {
  writeFixture();
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      ['--import', 'tsx', 'src/cli/index.ts', 'run1', scriptPath, '--jsonl-none', ...extraArgs],
      { cwd: langDir, timeout: 120_000, env: { ...process.env, ...env } },
    );
    return { code: 0, output: stdout + stderr };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, output: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

describe('CLI run1 option value validation', () => {
  it('rejects an unsupported snapshot frequency and names the supported values', async () => {
    const res = await runCli(['--snapshot-freq', 'bar']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --snapshot-freq value "bar": expected one of daily, monthly.');
  });

  it('accepts a supported snapshot frequency', async () => {
    const res = await runCli(['--snapshot-freq', 'monthly']);
    expect(res.code).not.toBe(2);
    expect(res.output).not.toContain('Invalid --snapshot-freq');
  });

  it('rejects an unsupported --log-level value', async () => {
    const res = await runCli(['--log-level', 'verbose']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --log-level value "verbose": expected one of debug, info, notice, warn, error.');
  });

  it('rejects an unsupported --loglevel alias value', async () => {
    const res = await runCli(['--loglevel', 'loud']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --loglevel value "loud"');
  });

  it('rejects an unsupported LOG_LEVEL environment value', async () => {
    const res = await runCli([], { LOG_LEVEL: 'verbose' });
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid LOG_LEVEL value "verbose": expected one of debug, info, notice, warn, error.');
  });

  it('rejects an unsupported --jsonl-level value', async () => {
    const res = await runCli(['--jsonl-level', 'trace']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --jsonl-level value "trace": expected one of debug, info, notice, warn, error.');
  });

  it('rejects an unsupported deprecated --journal-level value', async () => {
    const res = await runCli(['--journal-level', 'trace']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --journal-level value "trace"');
  });

  it.each([
    ['--bars', 'abc', 'Invalid --bars value "abc": expected a positive integer.'],
    ['--bars', '12abc', 'Invalid --bars value "12abc": expected a positive integer.'],
    ['--bars', '0', 'Invalid --bars value "0": expected a positive integer.'],
    ['--bars', '-5', 'Invalid --bars value "-5": expected a positive integer.'],
    ['--poll', 'soon', 'Invalid --poll value "soon": expected a non-negative integer (seconds).'],
    ['--poll', '-1', 'Invalid --poll value "-1": expected a non-negative integer (seconds).'],
    ['--max-polls', 'many', 'Invalid --max-polls value "many": expected a non-negative integer (0 = unlimited).'],
    ['--max-polls', '-1', 'Invalid --max-polls value "-1": expected a non-negative integer (0 = unlimited).'],
  ])('rejects %s %s', async (flag, value, expected) => {
    const res = await runCli([flag, value]);
    expect(res.code).toBe(2);
    expect(res.output).toContain(expected);
  });

  it.each([
    '--renderer', '--symbol', '--adapter', '--timeframe', '--bars', '--file', '--fill-file',
    '--from', '--to', '--poll', '--max-polls', '--log-level', '--loglevel', '--journal-dir',
    '--journal-name', '--jsonl-level', '--journal-level', '--snapshot-freq',
  ])('rejects %s when no value follows it', async (flag) => {
    const res = await runCli([flag]);
    expect(res.code).toBe(2);
    expect(res.output).toContain(`Invalid ${flag}: missing value`);
  });

  it('rejects a flag whose value is actually the next flag', async () => {
    const res = await runCli(['--symbol', '--timeframe', '15m']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --symbol: missing value; expected <ticker>.');
  });

  it('rejects a numeric flag followed by another flag', async () => {
    const res = await runCli(['--bars', '--from', '1735689600']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --bars: missing value; expected a positive integer.');
  });

  it('rejects a stray positional argument', async () => {
    const res = await runCli(['extra-token']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Unexpected argument "extra-token".');
  });

  it('still accepts valid numeric values', async () => {
    const res = await runCli(['--poll', '0', '--max-polls', '0', '--bars', '120']);
    expect(res.code).not.toBe(2);
    expect(res.output).not.toContain('Invalid --');
  });

  it('accepts --flag=value syntax and validates the value the same way', async () => {
    const bad = await runCli(['--snapshot-freq=bar']);
    expect(bad.code).toBe(2);
    expect(bad.output).toContain('Invalid --snapshot-freq value "bar": expected one of daily, monthly.');
    const ok = await runCli(['--snapshot-freq=monthly']);
    expect(ok.code).not.toBe(2);
    expect(ok.output).not.toContain('Invalid --snapshot-freq');
  });

  it('rejects a duplicate value flag', async () => {
    const res = await runCli(['--bars', '10', '--bars', '20']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Duplicate option "--bars": pass it once.');
  });

  it('rejects both --log-level and --loglevel', async () => {
    const res = await runCli(['--log-level', 'info', '--loglevel', 'warn']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Conflicting options "--log-level" and "--loglevel": pass one.');
  });

  it('rejects conflicting journal tier flags', async () => {
    const res = await runCli(['--jsonl-full']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Conflicting journal tier options: --jsonl-none, --jsonl-full.');
  });

  it('rejects a boolean flag given a value with "="', async () => {
    const res = await runCli(['--quiet=1']);
    expect(res.code).toBe(2);
    expect(res.output).toContain('Invalid --quiet: flag takes no value.');
  });
});
