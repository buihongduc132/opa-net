import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DecisionOutput } from '../output/DecisionBuilder.ts';

export interface SpawnEvalOpts {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Hard wall-clock cap; child is SIGKILLed on expiry. */
  timeoutMs?: number;
  /** Override for tests. */
  binPath?: string;
  bunBinary?: string;
}

export const DEFAULT_EVAL_TIMEOUT_MS = 10_000;

export function evalTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number.parseInt(env.PIOPANET_EVAL_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_EVAL_TIMEOUT_MS;
}

/**
 * Shared adapter bridge: spawn `bun bin/pi-opa-net.js eval "<cmd>" --json` and parse
 * the DecisionOutput. Bounded: the child is SIGKILLed after `timeoutMs` so a hung
 * evaluator can never outlive the gate call (rejects → caller applies fail-mode).
 */
export function spawnEval(command: string, opts: SpawnEvalOpts = {}): Promise<DecisionOutput> {
  const binPath =
    opts.binPath ?? resolve(fileURLToPath(import.meta.url), '../../../bin/pi-opa-net.js');
  const timeoutMs = opts.timeoutMs ?? evalTimeoutMs(opts.env ?? process.env);

  return new Promise((accept, reject) => {
    const child = spawn(opts.bunBinary ?? 'bun', [binPath, 'eval', command, '--json'], {
      cwd: opts.cwd ?? process.cwd(),
      env: opts.env ?? process.env,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`pi-opa-net eval timed out after ${timeoutMs}ms (killed)`));
        return;
      }
      if (code !== 0 && code !== 2) {
        // Exit code 0 = allow, 2 = deny. Anything else = subprocess error.
        reject(new Error(`pi-opa-net eval exited ${code}: ${stderr}`));
        return;
      }
      try {
        accept(JSON.parse(stdout.trim()) as DecisionOutput);
      } catch {
        reject(
          new Error(`pi-opa-net eval non-JSON stdout: ${stdout.slice(0, 200)}\nstderr: ${stderr}`),
        );
      }
    });
  });
}
