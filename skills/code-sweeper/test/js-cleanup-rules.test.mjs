import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scannerPath = fileURLToPath(new URL('../scripts/scan-patterns.mjs', import.meta.url));

/** Reports every line of the source as added to the file at `path` (the file need not exist on disk). */
function scanJs(path, source) {
  const changes = source.split('\n').map((text, index) => ({ side: 'added', line: index + 1, text }));
  const result = spawnSync(process.execPath, [scannerPath], { cwd: workspaceRoot, encoding: 'utf8', input: JSON.stringify({ files: [{ path, changes }] }) });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).candidates.filter((candidate) => candidate.ruleId === 'SWEEP-116');
}

// SS-119: the seeded-issues demo branch has a leftover console.log and a commented-out block in TypeScript,
// and the Inspector used to report 0 leads for them.

test('SWEEP-116 flags a leftover console call and debugger statement in TypeScript', () => {
  const found = scanJs('src/orders.ts', [
    'export function averageOrderValueCents(totals: number[]): number {',
    '  const sum = totals.reduce((a, b) => a + b, 0);',
    '  console.log("average order value debug", fmt(sum), totals.length);',
    '  debugger;',
    '  console.error("real failure", sum);',
    '  return Math.round(sum / totals.length);',
    '}',
  ].join('\n'));
  assert.deepEqual(found.map(({ line, signal }) => [line, signal]), [[3, 'debug-leftover'], [4, 'debug-leftover']]);
  assert.match(found[0].description, /console\.log\(\)/);
});

test('SWEEP-116 flags a run of commented-out code once, at its first line, with lower priority', () => {
  const found = scanJs('src/pricing.ts', [
    'export function couponPercent(code: string): number {',
    '  // const legacy = { OLD5: 5 };',
    '  // if (legacy[code]) return legacy[code];',
    '  return COUPONS[code] ?? 0;',
    '}',
  ].join('\n'));
  assert.equal(found.length, 1);
  assert.deepEqual([found[0].line, found[0].signal, found[0].priority, found[0].occurrenceCount], [2, 'commented-out-code', 'lower', 2]);
});

test('SWEEP-116 ignores prose comments, TODO, lint directives and doc comments', () => {
  const found = scanJs('src/orders.ts', [
    '// Same as formatMoney in money.ts',
    '// TODO: handle the empty list',
    '// eslint-disable-next-line no-console',
    '// @ts-expect-error legacy typing',
    '// return early when the list is empty',
    '/// <reference types="node" />',
    '/** Loads the orders. */',
    'const live = 1;',
  ].join('\n'));
  assert.deepEqual(found, []);
});

test('SWEEP-116 skips test files and does not run on other languages', () => {
  const source = 'console.log("debug");\n// const old = 1;';
  assert.deepEqual(scanJs('src/orders.test.ts', source), []);
  assert.deepEqual(scanJs('test/orders.spec.js', source), []);
  assert.deepEqual(scanJs('src/orders.py', source), []);
});
