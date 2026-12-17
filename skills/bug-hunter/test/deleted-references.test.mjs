import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPackets } from '../scripts/build-packets.mjs';
import { normalizeConfig } from '../scripts/lib/common.mjs';
import { findDeletedFileReferences } from '../scripts/lib/deleted-references.mjs';
import { scanCollected } from '../scripts/scan-patterns.mjs';

const config = normalizeConfig({ scan: { testFiles: { patterns: ['*.test.*'] } } });
const hit = (file, line, text) => ({ file, line, text });

/** A fake `git grep`: answers from a table keyed by search term and records what was asked. */
function fakeSearch(table) {
  const asked = [];
  const search = (term) => { asked.push(term); return table[term] ?? []; };
  return { search, asked };
}

test('a deleted file is searched by its path, its path without extension and its base name', () => {
  const { search, asked } = fakeSearch({
    proxySetup: [hit('src/app.ts', 4, "import { setup } from './proxySetup';")],
    'src/proxySetup': [hit('src/app.ts', 4, "import { setup } from 'src/proxySetup';")],
  });
  const result = findDeletedFileReferences([{ path: 'src/proxySetup.ts', status: 'deleted' }], config, { search });
  assert.deepEqual(asked, ['src/proxySetup.ts', 'src/proxySetup', 'proxySetup']);
  assert.equal(result.checked, 1);
  assert.equal(result.referenced, 1);
  assert.equal(result.findings.length, 1, 'the same line found by two terms is one lead');
  const [lead] = result.findings;
  assert.equal(lead.rule, 'DELETED_FILE_REFERENCE');
  assert.equal(lead.file, 'src/app.ts');
  assert.equal(lead.line, 4);
  assert.equal(lead.deletedFile, 'src/proxySetup.ts');
  assert.match(lead.snippet, /proxySetup/);
  assert.equal(lead.confidence, 'low');
});

test('a config file is checked too, but lock files, type declarations and other noise are not', () => {
  const { search, asked } = fakeSearch({});
  const removed = ['proxy.json', 'package-lock.json', 'types/api.d.ts', 'logo.png', 'notes.md'].map((path) => ({ path, status: 'deleted' }));
  const result = findDeletedFileReferences(removed, config, { search });
  assert.equal(result.checked, 1, 'only proxy.json is a source or config file worth searching for');
  assert.ok(asked.includes('proxy.json'));
  assert.equal(asked.some((term) => term.includes('lock') || term.includes('api') || term.includes('logo') || term.includes('notes')), false);
});

test('hits inside files that were also deleted, and the moved file itself, are ignored', () => {
  const { search } = fakeSearch({
    helpers: [hit('src/old-caller.ts', 1, "import './helpers'"), hit('src/live.ts', 2, "import './helpers'")],
  });
  const removed = [{ path: 'src/helpers.ts', status: 'deleted' }, { path: 'src/old-caller.ts', status: 'deleted' }];
  const { findings } = findDeletedFileReferences(removed, config, { search });
  assert.deepEqual(findings.filter((finding) => finding.deletedFile === 'src/helpers.ts').map((finding) => finding.file), ['src/live.ts']);
});

test('a generic base name only counts as a path-like reference', () => {
  const { search } = fakeSearch({
    index: [
      hit('a.ts', 1, "import { x } from './index';"),
      hit('b.ts', 2, "import { x } from '../lib/index';"),
      hit('c.ts', 3, "// see the index of results"),
      hit('d.ts', 4, 'const index = items.length;'),
      hit('e.json', 5, '"main": "index.ts"'),
    ],
  });
  const { findings } = findDeletedFileReferences([{ path: 'src/index.ts', status: 'deleted' }], config, { search });
  assert.deepEqual(findings.map((finding) => finding.file).sort(), ['a.ts', 'b.ts', 'e.json']);
});

test('the full path always counts, even for a generic name', () => {
  const { search } = fakeSearch({ 'src/utils.ts': [hit('docs.ts', 1, 'see src/utils.ts for details')] });
  const { findings } = findDeletedFileReferences([{ path: 'src/utils.ts', status: 'deleted' }], config, { search });
  assert.equal(findings.length, 1);
});

test('at most 10 leads per deleted file, and the lead says how many more were left out', () => {
  const many = Array.from({ length: 14 }, (_, index) => hit(`src/f${String(index).padStart(2, '0')}.ts`, 1, "import './gone'"));
  const { search } = fakeSearch({ gone: many });
  const { findings } = findDeletedFileReferences([{ path: 'src/gone.ts', status: 'deleted' }], config, { search });
  assert.equal(findings.length, 10);
  assert.ok(findings.every((finding) => finding.omittedReferences === 4));
  assert.match(findings.at(-1).message, /4 more references to this file were left out/);
  assert.doesNotMatch(findings[0].message, /left out/);
});

test('production references come before test references', () => {
  const { search } = fakeSearch({ gone: [hit('a.test.ts', 1, "import './gone'"), hit('z.ts', 1, "import './gone'")] });
  const { findings } = findDeletedFileReferences([{ path: 'src/gone.ts', status: 'deleted' }], config, { search });
  assert.deepEqual(findings.map((finding) => finding.file), ['z.ts', 'a.test.ts']);
});

test('a file moved to another folder is searched by its old path only, since every import of the new place would match its name', () => {
  const { search, asked } = fakeSearch({});
  findDeletedFileReferences([{ path: 'old/helpers.ts', status: 'renamed', renamedTo: 'lib/helpers.ts' }], config, { search });
  assert.deepEqual(asked, ['old/helpers.ts', 'old/helpers']);
  const renamed = fakeSearch({});
  findDeletedFileReferences([{ path: 'src/old-name.ts', status: 'renamed', renamedTo: 'src/new-name.ts' }], config, { search: renamed.search });
  assert.ok(renamed.asked.includes('old-name'), 'a rename to a different name searches the old name too');
});

test('a search that fails is counted as not checked, never as nothing found', () => {
  const search = () => { throw new Error('git failed'); };
  const result = findDeletedFileReferences([{ path: 'src/gone.ts', status: 'deleted' }], config, { search });
  assert.deepEqual({ checked: result.checked, referenced: result.referenced, notChecked: result.notChecked }, { checked: 0, referenced: 0, notChecked: 1 });
});

test('the scan reports the leads, counts them by rule and keeps the coverage line honest', () => {
  const collected = { files: [], removedFiles: [{ path: 'src/gone.ts', status: 'deleted' }, { path: 'src/also-gone.ts', status: 'deleted' }] };
  const none = scanCollected(collected, config, { search: () => [] });
  assert.deepEqual(none.script_findings, []);
  assert.deepEqual(none.coverage.deletedFiles, { checked: 2, referenced: 0, notChecked: 0 });
  assert.match(none.coverage.line, /Deleted files: 2 files checked for leftover references, none still referenced/);

  const some = scanCollected(collected, config, { search: (term) => (term === 'gone' ? [hit('src/app.ts', 3, "import './gone'")] : []) });
  assert.equal(some.script_findings.length, 1);
  assert.equal(some.summary.findingsByRule.DELETED_FILE_REFERENCE, 1);
  assert.match(some.coverage.line, /Deleted files: 2 files checked for leftover references, 1 file still referenced/);
});

test('nothing is said about deleted files when the branch deleted none, or when the rule is disabled', () => {
  assert.doesNotMatch(scanCollected({ files: [], removedFiles: [] }, config, { search: () => [] }).coverage.line, /Deleted files/);
  assert.doesNotMatch(scanCollected({ files: [] }, config, { search: () => [] }).coverage.line, /Deleted files/);
  const disabled = normalizeConfig({ rules: { disabled: ['DELETED_FILE_REFERENCE'] } });
  let searched = false;
  const result = scanCollected({ files: [], removedFiles: [{ path: 'a.ts', status: 'deleted' }] }, disabled, { search: () => { searched = true; return []; } });
  assert.equal(searched, false);
  assert.doesNotMatch(result.coverage.line, /Deleted files/);
});

test('a search that could not run is said plainly in the coverage line', () => {
  const result = scanCollected({ files: [], removedFiles: [{ path: 'a.ts', status: 'deleted' }] }, config, { search: () => { throw new Error('x'); } });
  assert.match(result.coverage.line, /Deleted files: 1 file could not be searched for leftover references/);
});

test('each deleted file with references gets its own packet listing every reference', () => {
  const finding = (file, line) => ({ file, line, side: 'current', rule: 'DELETED_FILE_REFERENCE', severity: 'MEDIUM', confidence: 'low', deletedFile: 'src/gone.ts', deletedStatus: 'deleted', matched: 'gone', snippet: "import './gone'", message: 'Still refers to `src/gone.ts`' });
  const result = buildPackets(
    { comparisonBase: 'abc', files: [] },
    { script_findings: [finding('src/app.ts', 3), finding('src/app.test.ts', 9)], signals: {} },
    undefined,
    { contextLines: 2, isTestFile: (path) => /\.test\./.test(path), readLines: () => undefined },
  );
  assert.equal(result.packets.length, 1);
  const [packet] = result.packets;
  assert.equal(packet.kind, 'deleted-file-references');
  assert.equal(packet.file, 'src/gone.ts');
  assert.equal(packet.status, 'deleted');
  assert.deepEqual(packet.references.map(({ file, line, isTest }) => ({ file, line, isTest })), [
    { file: 'src/app.ts', line: 3, isTest: false },
    { file: 'src/app.test.ts', line: 9, isTest: true },
  ]);
  assert.match(packet.risk.reasons[0], /2 remaining references to a deleted file/);
  assert.equal(packet.id, 'P1');
});
