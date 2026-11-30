import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { evalTimeoutMs, spawnEval } from '../../../src/util/spawnEval.ts';

const HANG = resolve(import.meta.dir, '../../fixtures/hang-eval.js');

describe('spawnEval', () => {
  it('evaluates a real command via the CLI (deny exit 2 parsed)', async () => {
    const d = await spawnEval('git stash pop', { timeoutMs: 20_000 });
    expect(d.decision).toBe('deny');
  }, 30_000);

  it('SIGKILLs a hung evaluator after timeoutMs and rejects', async () => {
    const t = Date.now();
    await expect(spawnEval('ls', { binPath: HANG, timeoutMs: 300 })).rejects.toThrow(/timed out/);
    expect(Date.now() - t).toBeLessThan(5_000);
  }, 10_000);

  it('reads PIOPANET_EVAL_TIMEOUT_MS, defaults to 10s on garbage', () => {
    expect(evalTimeoutMs({ PIOPANET_EVAL_TIMEOUT_MS: '1234' })).toBe(1234);
    expect(evalTimeoutMs({ PIOPANET_EVAL_TIMEOUT_MS: 'x' })).toBe(10_000);
    expect(evalTimeoutMs({})).toBe(10_000);
  });
});
