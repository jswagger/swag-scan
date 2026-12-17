import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRemovedFiles } from '../removed-files.mjs';

test('deleted and renamed-away paths are listed; added, modified and copied files are not', () => {
  const output = ['A', 'new.ts', 'M', 'changed.ts', 'D', 'gone.ts', 'R100', 'old/helpers.ts', 'lib/helpers.ts', 'C75', 'source.ts', 'copy.ts', 'D', 'gone.json', 'T', 'mode.sh', ''].join('\0');
  assert.deepEqual(parseRemovedFiles(output), [
    { path: 'gone.ts', status: 'deleted' },
    { path: 'old/helpers.ts', status: 'renamed', renamedTo: 'lib/helpers.ts' },
    { path: 'gone.json', status: 'deleted' },
  ]);
});

test('empty output and paths with spaces are handled', () => {
  assert.deepEqual(parseRemovedFiles(''), []);
  assert.deepEqual(parseRemovedFiles(['D', 'my folder/a file.ts', ''].join('\0')), [{ path: 'my folder/a file.ts', status: 'deleted' }]);
});
