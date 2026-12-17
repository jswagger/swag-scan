import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { findLongSwiftFunctions } from '../scripts/function-length.mjs';

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scannerPath = fileURLToPath(new URL('../scripts/scan-patterns.mjs', import.meta.url));

function scan(files) {
  const result = spawnSync(process.execPath, [scannerPath], { cwd: workspaceRoot, encoding: 'utf8', input: JSON.stringify({ files }) });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/** Writes the Swift source to disk (the scanner reads the real file) and reports every line as added. */
function scanSwift(context, name, source, { addedOnly } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-swift-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, name);
  writeFileSync(path, source);
  const lines = source.split('\n');
  const changes = lines.map((text, index) => ({ side: 'added', line: index + 1, text })).filter((change) => !addedOnly || addedOnly.includes(change.line));
  return scan([{ path, changes }]).candidates.map(({ ruleId, line, signal }) => ({ ruleId, line, ...(signal ? { signal } : {}) }));
}

const only = (candidates, ruleId) => candidates.filter((candidate) => candidate.ruleId === ruleId);

// --- SWEEP-113: force operations and ignored errors --------------------------------------------

test('SWEEP-113 flags a new !, try! and as!, and ignores !=, negation, strings and comments', (context) => {
  const found = only(scanSwift(context, 'Feed.swift', [
    'func load() {',
    '    let user = session.user!',
    '    let data = try! decode(raw)',
    '    let feed = object as! Feed',
    '    let name = user.profile!.name',
    '    if !ready && count != 0 { return }',
    '    let text = "wow!"',
    '    // let skipped = value!',
    '    let call = make()!',
    '}',
  ].join('\n')), 'SWEEP-113');
  assert.deepEqual(found.map((candidate) => candidate.line), [2, 3, 4, 5, 9]);
});

test('SWEEP-113 does not flag implicitly unwrapped declarations or test files', (context) => {
  assert.deepEqual(only(scanSwift(context, 'View.swift', [
    'final class View {',
    '    @IBOutlet weak var label: UILabel!',
    '    var delegate: Delegate! = nil',
    '    private var model: Model!',
    '}',
  ].join('\n')), 'SWEEP-113'), []);
  const directory = mkdtempSync(join(tmpdir(), 'code-sweeper-swift-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'Tests', 'FeedTests.swift');
  const report = scan([{ path, changes: [{ side: 'added', line: 1, text: '    let user = session.user!' }] }]);
  assert.deepEqual(only(report.candidates, 'SWEEP-113'), []);
});

test('SWEEP-113 flags an empty or print-only catch and a discarded try?, but not a catch that handles the error', (context) => {
  const found = only(scanSwift(context, 'Store.swift', [
    'func save() {',
    '    do {',
    '        try store.save()',
    '    } catch {',
    '    }',
    '    do { try other() } catch { }',
    '    do {',
    '        try more()',
    '    } catch {',
    '        print(error)',
    '    }',
    '    do {',
    '        try handled()',
    '    } catch {',
    '        report(error)',
    '    }',
    '    try? cache.warm()',
    '    let value = try? parse(raw)',
    '}',
  ].join('\n')), 'SWEEP-113');
  assert.deepEqual(found.map(({ line, signal }) => [line, signal]), [
    [4, 'ignored-error'],
    [6, 'ignored-error'],
    [9, 'ignored-error'],
    [17, 'discarded-try'],
  ]);
});

// --- SWEEP-114: Swift function length ----------------------------------------------------------

const body = (count) => Array.from({ length: count }, (_, index) => `        step${index}()`);
const allAdded = (lines) => new Set(lines.map((_, index) => index + 1));
const long = (lines, max = 5) => findLongSwiftFunctions(lines, allAdded(lines), max).map(({ name, bodyLines, line }) => ({ name, bodyLines, line }));

test('SWEEP-114 measures func, init, deinit and computed properties such as a SwiftUI body', () => {
  assert.deepEqual(long(['    func build() throws -> Feed {', ...body(6), '    }']), [{ name: 'build', bodyLines: 6, line: 1 }]);
  assert.deepEqual(long(['    public init(id: Int) {', ...body(6), '    }']), [{ name: 'init', bodyLines: 6, line: 1 }]);
  assert.deepEqual(long(['    deinit {', ...body(6), '    }']), [{ name: 'deinit', bodyLines: 6, line: 1 }]);
  assert.deepEqual(long(['    var body: some View {', ...body(6), '    }']), [{ name: 'body', bodyLines: 6, line: 1 }]);
});

test('SWEEP-114 handles attributes, multi-line signatures, comments and short functions', () => {
  assert.deepEqual(long(['    @MainActor private func refresh(', '        force: Bool,', '        id: Int', '    ) async -> Feed {', ...body(6), '    }']),
    [{ name: 'refresh', bodyLines: 6, line: 1 }]);
  assert.deepEqual(long(['    func quiet() {', '        // a comment', ...body(5), '    }']), []);
  assert.deepEqual(long(['    func tiny() { }']), []);
});

test('SWEEP-114 does not take a protocol requirement\'s neighbour as its body', () => {
  assert.deepEqual(long(['protocol Loading {', '    func fetch()', '    func other() {', ...body(6), '    }', '}']), [{ name: 'other', bodyLines: 6, line: 3 }]);
});

test('SWEEP-114 reports an existing long function only when enough of it changed', () => {
  const lines = ['    func build() {', ...body(6), '    }'];
  assert.deepEqual(findLongSwiftFunctions(lines, new Set([3]), 5, 3), []);
  assert.equal(findLongSwiftFunctions(lines, new Set([3, 4, 5]), 5, 3).length, 1);
  assert.equal(findLongSwiftFunctions(lines, new Set([1]), 5, 3).length, 1, 'a new function is always reported');
});

test('SWEEP-114 through the scanner uses the configured threshold and names a SwiftUI body', (context) => {
  const source = ['struct FeedView: View {', '    var body: some View {', ...Array.from({ length: 52 }, (_, index) => `        Text("row ${index}")`), '    }', '}'].join('\n');
  const found = only(scanSwift(context, 'FeedView.swift', source), 'SWEEP-114');
  assert.deepEqual(found.map((candidate) => candidate.line), [2]);
});

// --- SWEEP-115: leftovers ----------------------------------------------------------------------

test('SWEEP-115 flags leftover print, debugPrint, dump and NSLog, but not inside #if DEBUG or in main.swift', (context) => {
  const source = [
    'func load() {',
    '    print("loading")',
    '    debugPrint(state)',
    '    #if DEBUG',
    '    print("debug only")',
    '    #else',
    '    NSLog("release")',
    '    #endif',
    '    #if !DEBUG',
    '    dump(state)',
    '    #else',
    '    print("also debug")',
    '    #endif',
    '    logger.info("fine")',
    '}',
  ].join('\n');
  const found = only(scanSwift(context, 'Feed.swift', source), 'SWEEP-115');
  assert.deepEqual(found.map((candidate) => candidate.line), [2, 3, 7, 10]);
  assert.deepEqual(only(scanSwift(context, 'main.swift', 'print("hello")\n'), 'SWEEP-115'), []);
});

test('SWEEP-115 flags runs of commented-out code, not prose, MARK, TODO or doc comments', (context) => {
  const source = [
    '// MARK: - Loading',
    '// TODO: handle the empty state',
    '/// Loads the feed.',
    '// return early when the list is empty',
    '// This is why we keep the cache (see ticket 12)',
    '// let old = compute(5)',
    '// oldCall(thing)',
    '// if ready {',
    '// }',
    'let live = 1',
    '// self.value = other',
  ].join('\n');
  const found = only(scanSwift(context, 'Feed.swift', source), 'SWEEP-115');
  assert.deepEqual(found.map(({ line, signal }) => [line, signal]), [[6, 'commented-out-code'], [11, 'commented-out-code']]);
});

test('Swift files are scanned by the general rules too, such as the file-size rule', (context) => {
  const source = Array.from({ length: 520 }, (_, index) => `let value${index} = ${index}`).join('\n');
  assert.equal(only(scanSwift(context, 'Big.swift', source), 'SWEEP-111').length, 1);
});

test('SWEEP-114 says how many lines of a Swift function this diff added and whether it is new', () => {
  const lines = ['    func build() throws -> Feed {', ...body(30), '    }'];
  const all = findLongSwiftFunctions(lines, allAdded(lines), 5);
  assert.deepEqual(all.map(({ addedLines, totalLines, isNew }) => ({ addedLines, totalLines, isNew })), [{ addedLines: 32, totalLines: 32, isNew: true }]);
  const some = findLongSwiftFunctions(lines, new Set(Array.from({ length: 22 }, (_, index) => index + 5)), 5, 20);
  assert.deepEqual(some.map(({ addedLines, totalLines, isNew }) => ({ addedLines, totalLines, isNew })), [{ addedLines: 22, totalLines: 32, isNew: false }]);
});
