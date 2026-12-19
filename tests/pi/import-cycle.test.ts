import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// pi 1.0 extension loader fails with "Cannot read properties of undefined (reading 'default')"
// when the extension entry sits in an ESM import cycle (index.ts <-> runtime-self-check.ts).
const DIR = resolve(import.meta.dir, '../../src/pi');

function localImports(file: string): string[] {
  const src = readFileSync(join(DIR, file), 'utf-8');
  const out: string[] = [];
  for (const m of src.matchAll(/(?:import|export)[^'"]*from\s+['"]\.\/([^'"]+)['"]/g))
    out.push(m[1]);
  return out;
}

describe('src/pi import graph', () => {
  it('has no import cycle reachable from the extension entry index.ts', () => {
    const files = new Set(readdirSync(DIR).filter((f) => f.endsWith('.ts')));
    const cycles: string[] = [];
    const walk = (f: string, path: string[]) => {
      if (path.includes(f)) {
        cycles.push([...path, f].join(' -> '));
        return;
      }
      if (!files.has(f)) return;
      for (const d of localImports(f)) walk(d, [...path, f]);
    };
    walk('index.ts', []);
    expect(cycles).toEqual([]);
  });
});
