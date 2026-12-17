import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scannerPath = fileURLToPath(new URL('../scripts/scan-patterns.mjs', import.meta.url));

function scan(files, args = []) {
  const result = spawnSync(process.execPath, [scannerPath, ...args], {
    cwd: workspaceRoot,
    encoding: 'utf8',
    input: JSON.stringify({ files }),
  });
  assert.equal(result.status, 0, result.stderr);
  return { ...JSON.parse(result.stdout), stderr: result.stderr };
}

test('complexity patterns apply to Python test files and long Python functions', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = join(directory, 'long.py');
  const lines = ['def long_task():', ...Array.from({ length: 51 }, (_, index) => `    value_${index} = ${index}`)];
  writeFileSync(path, lines.join('\n'));
  const report = scan([
    { path, changes: [{ side: 'added', line: 1, text: lines[0] }, { side: 'added', line: 2, text: lines[1] }] }, // a new long function
    {
      path: 'test/test_api.py',
      changes: [
        { side: 'added', line: 1, text: 'if first and second or third and fourth or fifth and sixth:' },
        { side: 'added', line: 2, text: 'result = left if first else middle if second else right' },
      ],
    },
  ]);

  assert.equal('changedTests' in report, false, 'which tests changed is Test Tailor\'s business now');
  assert(report.candidates.some((candidate) => candidate.ruleId === 'SWEEP-103'));
  assert(report.candidates.some((candidate) => candidate.ruleId === 'SWEEP-102'));
  assert(report.candidates.some((candidate) => candidate.ruleId === 'SWEEP-106' && candidate.path === path));
});

test('duplicate statements require a long line or a repeated block and ignore common idioms', () => {
  const repeated = 'result = calculate_value(input_data, include_metadata=true)';
  const report = scan([
    {
      path: 'src/first.py',
      changes: [
        { side: 'added', line: 1, text: repeated },
        { side: 'added', line: 2, text: repeated },
        { side: 'added', line: 3, text: 'import unittest' },
        { side: 'added', line: 4, text: 'import unittest' },
        { side: 'added', line: 5, text: 'except Exception:' },
        { side: 'added', line: 6, text: 'except Exception:' },
        { side: 'added', line: 7, text: 'if __name__ == "__main__":' },
        { side: 'added', line: 8, text: 'if __name__ == "__main__":' },
        { side: 'added', line: 9, text: 'sut = create_subject()' },
        { side: 'added', line: 10, text: 'sut = create_subject()' },
        { side: 'added', line: 11, text: 'await waitFor(() => ready)' },
        { side: 'added', line: 12, text: 'await waitFor(() => ready)' },
        { side: 'added', line: 13, text: '});' },
        { side: 'added', line: 14, text: '});' },
        { side: 'added', line: 15, text: 'label: "value",' },
        { side: 'added', line: 16, text: 'label: "value",' },
        { side: 'added', line: 17, text: 'short = one' },
        { side: 'added', line: 18, text: 'short = one' },
      ],
    },
    { path: 'src/second.py', changes: [{ side: 'added', line: 1, text: repeated }] },
    {
      path: 'testdata/description.txt',
      changes: [{ side: 'added', line: 1, text: `# ${'prose '.repeat(40)}` }],
    },
    { path: 'fixtures/settings.json', changes: [{ side: 'added', line: 1, text: `{"value":"${'x'.repeat(160)}"}` }] },
  ]);
  const duplicates = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');

  assert.equal(duplicates.length, 1);
  assert(duplicates.every((candidate) => candidate.path === 'src/first.py'));
  assert.equal(duplicates[0].occurrenceCount, 2);
  assert.equal(report.candidates.some((candidate) => candidate.path.endsWith('.txt') || candidate.path.endsWith('.json')), false);
  assert.equal(duplicates.some((candidate) => candidate.line >= 11), false);
});

test('duplicate multi-line blocks are reported, and any findings are JavaScript or TypeScript only', () => {
  const block = [
    'const first = calculateFirstValue(input);',
    'const second = calculateSecondValue(input);',
    'return combineValues(first, second);',
  ];
  const changes = [
    ...block.map((text, index) => ({ side: 'added', line: index + 1, text })),
    ...block.map((text, index) => ({ side: 'added', line: index + 5, text })),
    { side: 'added', line: 9, text: 'const value = input as any;' },
    { side: 'added', line: 10, text: 'function accept(value: any) {' },
  ];
  const report = scan([
    { path: 'src/example.ts', changes },
    { path: 'src/example.py', changes: [{ side: 'added', line: 1, text: 'value = input as any' }] },
  ]);

  const duplicateBlocks = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');
  assert.equal(duplicateBlocks.length, 1);
  assert.equal(duplicateBlocks[0].line, 1);
  assert.equal(duplicateBlocks[0].blockLength, 3);
  assert.equal(duplicateBlocks[0].occurrenceCount, 2);
  assert.equal(report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-107').length, 2);
  assert.equal(
    report.candidates.some((candidate) => candidate.path.endsWith('.py') && candidate.ruleId === 'SWEEP-107'),
    false,
  );
  assert.match(report.stderr, /scanning 9 added lines across 2 files/);
  assert.match(report.stderr, /Pass a base ref or adjust scan\.exclude/);
  assert.match(report.stderr, /found \d+ candidates/);
});

test('SWEEP-105 reports repeated blocks containing yield lines but ignores yield-only blocks', () => {
  const mixedBlock = [
    'const result = await fetchOrders(orgGuid, customerGuid);',
    'yield put(ordersActions.setOrders(result.items, result.total));',
    'yield put(ordersActions.setLoading(false));',
  ];
  const yieldOnlyBlock = [
    'yield put(ordersActions.setLoading(true));',
    'yield put(ordersActions.setError(null));',
    'yield put(ordersActions.setOrders([], 0));',
  ];
  const changesFor = (lines) => [
    ...lines.map((text, index) => ({ side: 'added', line: 10 + index, text })),
    ...lines.map((text, index) => ({ side: 'added', line: 30 + index, text })),
  ];
  const mixedCandidates = scan([{
    path: 'src/sagas/orders.ts',
    changes: changesFor(mixedBlock),
  }]).candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');
  const yieldOnlyCandidates = scan([{
    path: 'src/sagas/orders.ts',
    changes: changesFor(yieldOnlyBlock),
  }]).candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');
  const repeatedYieldStatement = yieldOnlyBlock[0];
  const singleStatementCandidates = scan([{
    path: 'src/sagas/orders.ts',
    changes: [10, 20, 30, 40].map((line) => ({
      side: 'added',
      line,
      text: repeatedYieldStatement,
    })),
  }]).candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');

  assert.equal(mixedCandidates.length, 1);
  assert.equal(mixedCandidates[0].blockLength, 3);
  assert.equal(mixedCandidates[0].occurrenceCount, 2);
  assert.equal(mixedCandidates[0].line, 10);
  assert.deepEqual(yieldOnlyCandidates, []);
  assert.deepEqual(singleStatementCandidates, []);
});

test('duplicate blocks collapse to one occurrence-aware candidate and suppress helper/side-effect repeats', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = join(directory, 'sagas.ts');
  const block = [
    'const firstValue = calculateFirst(input);',
    'const secondValue = calculateSecond(input);',
    'return combine(firstValue, secondValue);',
  ];
  const lines = [
    'const buildCustomerParams = (value: Input) => value;',
    'function firstSaga() {',
    'const params = buildCustomerParams({ customerGuid, orgGuid });',
    ...block,
    'yield put(listActions.setPanelLoading(false));',
    '}',
    'function secondSaga() {',
    'const params = buildCustomerParams({ customerGuid, orgGuid });',
    ...block,
    'yield put(listActions.setPanelLoading(false));',
    '}',
    'function thirdSaga() {',
    ...block,
    'yield put(listActions.setPanelLoading(false));',
    '}',
  ];
  writeFileSync(path, lines.join('\n'));
  const report = scan([{
    path,
    changes: lines.map((text, index) => ({ side: 'added', line: index + 1, text })),
  }]);
  const duplicates = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');

  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].line, 4);
  assert.equal(duplicates[0].blockLength, 4);
  assert.equal(duplicates[0].occurrenceCount, 3);
  assert.equal(duplicates[0].enclosingFunctionChange, 'new');
  assert.equal(report.candidates.some((candidate) => /buildCustomerParams/.test(candidate.evidence)), false);
  assert.equal(report.candidates.some((candidate) => /setPanelLoading/.test(candidate.evidence)), false);
});

test('SWEEP-107 detects generic any, type assertions, and specific-to-any loosening', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = join(directory, 'types.ts');
  const lines = [
    '): Generator<any, void, any> => {',
    'type Result = Record<string, any>;',
    'const value = (fieldAcres as number);',
  ];
  writeFileSync(path, lines.join('\n'));
  const report = scan([{
    path,
    changes: [
      { side: 'removed', line: 1, text: '): Generator<PutEffect<any>, void, any> => {' },
      ...lines.map((text, index) => ({ side: 'added', line: index + 1, text })),
    ],
  }]);
  const candidates = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-107');

  assert.equal(candidates.length, 3);
  assert(candidates.some((candidate) => candidate.signal === 'specific-type-replaced-with-any'));
  assert(candidates.some((candidate) => candidate.evidence.includes('Record<string, any>')));
  assert(candidates.some((candidate) => candidate.signal === 'type-assertion' && candidate.priority === 'lower'));
});

test('test quality is left to Test Tailor: trivial assertions, repeated fixtures and sibling test shapes are not reported', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = join(directory, 'panel.test.ts');
  const lines = [
    'it("only checks that fn exists and makes no behavioral assertions, so the descriptive title spells out what is missing and fails to verify any observable result", () => {',
    '  expect(typeof fn).toBe("function");',
    '});',
    'it("only checks that fn is defined", () => {',
    '  expect(fn).toBeDefined();',
    '});',
    'it("first case", () => {',
    '  const fixture = { value: 1 } as any;',
    '  const result = fn(fixture);',
    '  expect(result.ready).toBe(true);',
    '  expect(result.value).toBe(1);',
    '});',
    'it("second case", () => {',
    '  const fixture = { value: 1 } as any;',
    '  const result = fn(fixture);',
    '  expect(result.ready).toBe(true);',
    '  expect(result.value).toBe(1);',
    '});',
    'it("third case", () => {',
    '  const fixture = { value: 1 };',
    '  const result = fn(fixture);',
    '  expect(result.ready).toBe(true);',
    '  expect(result.value).toBe(1);',
    '});',
  ];
  writeFileSync(path, lines.join('\n'));
  const report = scan([{
    path,
    changes: lines.map((text, index) => ({ side: 'added', line: index + 1, text })),
  }]);
  const candidates = report.candidates.filter((candidate) => candidate.path === path);

  for (const retired of ['SWEEP-108', 'SWEEP-109', 'SWEEP-110']) {
    assert.equal(candidates.some((candidate) => candidate.ruleId === retired), false, `${retired} moved to Test Tailor`);
  }
  assert.equal(candidates.some((candidate) => candidate.ruleId === 'SWEEP-105'), false);
  assert.equal(candidates.some((candidate) => candidate.ruleId === 'SWEEP-101'), false);
});

test('candidate reports identify changed versus pre-existing enclosing functions', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = join(directory, 'functions.ts');
  const lines = [
    'function existingSaga() {',
    '  const value = calculateValue(input, includeMetadata=true);',
    '  const value = calculateValue(input, includeMetadata=true);',
    '}',
    'function newSaga() {',
    '  const value = calculateNewValue(input, includeMetadata=true);',
    '  const value = calculateNewValue(input, includeMetadata=true);',
    '}',
  ];
  writeFileSync(path, lines.join('\n'));
  const report = scan([{
    path,
    changes: [
      { side: 'added', line: 2, text: lines[1] },
      { side: 'added', line: 3, text: lines[2] },
      { side: 'added', line: 5, text: lines[4] },
      { side: 'added', line: 6, text: lines[5] },
      { side: 'added', line: 7, text: lines[6] },
    ],
  }]);
  const candidates = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-105');

  assert.equal(candidates.length, 2);
  assert.equal(candidates.find((candidate) => candidate.enclosingFunction === 'existingSaga')
    ?.enclosingFunctionChange, 'existing');
  assert.equal(candidates.find((candidate) => candidate.enclosingFunction === 'newSaga')
    ?.enclosingFunctionChange, 'new');
});

test('file-size signal only reports oversized files that grow in the diff', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const path = join(directory, 'large.ts');
  const lines = Array.from({ length: 501 }, (_, index) => `const value${index} = ${index};`);
  writeFileSync(path, lines.join('\n'));
  const report = scan([{
    path,
    changes: [{ side: 'added', line: 501, text: lines[500] }],
  }]);
  assert(report.candidates.some((candidate) => candidate.ruleId === 'SWEEP-111'));

  const unchanged = scan([{
    path,
    changes: [
      { side: 'removed', line: 1, text: 'old line' },
      { side: 'added', line: 1, text: 'new line' },
    ],
  }]);
  assert.equal(unchanged.candidates.some((candidate) => candidate.ruleId === 'SWEEP-111'), false);
});

test('large diffs announce their size and suggest scoping', () => {
  const changes = Array.from({ length: 10000 }, (_, index) => ({
    side: 'added',
    line: index + 1,
    text: `value_${index} = ${index}`,
  }));
  const report = scan([{ path: 'src/large.py', changes }]);

  const largeDiffNotice = 'scanning 10,000 added lines across 1 file; large diffs may yield thousands of candidates';
  assert(report.stderr.includes(largeDiffNotice));
  assert.match(report.stderr, /Pass a base ref or adjust scan\.exclude/);
});

test('scanner preserves collection metadata and honors review-only arguments', () => {
  const report = scan([{
    path: 'src/example.ts',
    changes: [{ side: 'added', line: 1, text: 'const value = 1;' }],
  }], ['--no-fix']);

  assert.equal(report.autoFixEnabled, false);
  assert.equal(report.baseRef, undefined);
  assert.equal(report.excludedCount, 0);
});
test('SWEEP-112 flags a changed JS function over maxFunctionLines but not one exactly at the limit', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));

  const steps = (count) => Array.from({ length: count }, (_, index) => `  step${index}();`);
  const lines = ['function tooLong() {', ...steps(51), '}', 'function atLimit() {', ...steps(50), '}'];
  const path = join(directory, 'jobs.js');
  writeFileSync(path, lines.join('\n'));
  const report = scan([{ path, changes: lines.map((text, index) => ({ side: 'added', line: index + 1, text })) }]);

  const flagged = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-112');
  assert.deepEqual(flagged.map(({ line, severity }) => ({ line, severity })), [{ line: 1, severity: 'dusty' }]);
  assert.match(flagged[0].description, /tooLong has 51 nonblank body lines/);
  assert.match(flagged[0].description, /this branch added 53 of its 53 lines \(the function is new\)/);
  assert.deepEqual(
    { functionLines: flagged[0].functionLines, addedFunctionLines: flagged[0].addedFunctionLines, functionIsNew: flagged[0].functionIsNew },
    { functionLines: 53, addedFunctionLines: 53, functionIsNew: true },
  );
});

test('a small edit inside a long existing function is not flagged, a new or heavily changed one is (SWEEP-106)', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'long.py');
  const lines = ['def long_task():', ...Array.from({ length: 60 }, (_, index) => `    value_${index} = ${index}`)];
  writeFileSync(path, lines.join('\n'));
  const ruleIds = (changes) => scan([{ path, changes }]).candidates.filter((candidate) => candidate.path === path).map((candidate) => candidate.ruleId);
  const added = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => ({ side: 'added', line: from + index, text: lines[from + index - 1] }));
  assert.deepEqual(ruleIds(added(5, 7)), [], 'three lines changed in an old 60-line function');
  assert(ruleIds(added(5, 30)).includes('SWEEP-106'), '26 lines changed');
  const lead = scan([{ path, changes: added(5, 30) }]).candidates.find((candidate) => candidate.ruleId === 'SWEEP-106');
  assert.match(lead.description, /this branch added 26 of its 61 lines \(the function already existed\)/);
  assert.equal(lead.functionIsNew, false);
});

test('SWEEP-107 ignores import and export renames, and marks any as only a type argument as lower priority', () => {
  const report = scan([{
    path: 'src/app.ts',
    changes: [
      { side: 'added', line: 1, text: "import * as helpers from './helpers';" },
      { side: 'added', line: 2, text: "import { Thing as Other } from './thing';" },
      { side: 'added', line: 3, text: "export { Thing as Renamed } from './thing';" },
      { side: 'added', line: 4, text: 'const data = JSON.parse(text) as any;' },
      { side: 'added', line: 5, text: 'const bag: Record<string, any> = {};' },
    ],
  }]);
  const found = report.candidates.filter((candidate) => candidate.ruleId === 'SWEEP-107');
  assert.deepEqual(found.map((candidate) => candidate.path + ':' + candidate.line), ['src/app.ts:4', 'src/app.ts:5']);
  assert.equal(found[0].priority, undefined, 'as any stays a normal lead');
  assert.equal(found[1].signal, 'any-type-argument');
  assert.equal(found[1].priority, 'lower');
});

test('SWEEP-111 flags new files, files that just crossed the limit, or real growth, not a one-line edit to a big file', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const big = join(directory, 'big.ts');
  writeFileSync(big, Array.from({ length: 900 }, (_, index) => `const v${index} = ${index};`).join('\n'));
  const change = (count) => Array.from({ length: count }, (_, index) => ({ side: 'added', line: 900 - count + index + 1, text: 'x' }));
  const flagged = (file) => scan([file]).candidates.some((candidate) => candidate.ruleId === 'SWEEP-111');
  assert.equal(flagged({ path: big, changes: change(2) }), false, 'a 900-line file that grew by 2');
  assert.equal(flagged({ path: big, changes: change(60) }), true, 'grew by 60');
  assert.equal(flagged({ path: big, status: 'added', changes: change(2) }), true, 'a new file');
  assert.equal(flagged({ path: big, changes: change(2).concat(Array.from({ length: 398 }, (_, index) => ({ side: 'added', line: index + 1, text: 'x' }))) }), true, 'crossed 500 lines in this change');
});
