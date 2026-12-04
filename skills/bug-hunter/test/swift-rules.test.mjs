import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { isCommentLine, groupHunks, isTrivialHunk, isWholeDeclarationRemoval } from '../scripts/lib/hunks.mjs';
import { analyzeHunk, parseSignature } from '../scripts/lib/rules-regression.mjs';
import { scanCollected } from '../scripts/scan-patterns.mjs';
import { languageForPath, loadConfig } from '../scripts/lib/common.mjs';

const removed = (line, text) => ({ side: 'removed', line, text });
const added = (line, text) => ({ side: 'added', line, text });

function analyze(changes, isTest = false) {
  return groupHunks(changes)
    .filter((hunk) => !isTrivialHunk(hunk))
    .flatMap((hunk) => analyzeHunk(hunk, { language: 'swift', isTest, fileChanges: changes }))
    .map((finding) => finding.rule);
}

test('Swift files are detected, and Objective-C is not', () => {
  assert.equal(languageForPath('Sources/App/Feed.swift'), 'swift');
  assert.equal(languageForPath('Package.swift'), 'swift');
  assert.equal(languageForPath('Legacy/Feed.m'), undefined);
});

test('removing a guard let or an optional check is REMOVED_GUARD', () => {
  assert.deepEqual(analyze([removed(4, '    guard let user = session.user else { return }'), added(4, '    let user = session.user!')]), ['REMOVED_GUARD']);
  assert.deepEqual(analyze([removed(4, '    if let token = store.token {'), added(4, '    let token = store.token')]), ['REMOVED_GUARD']);
  assert.deepEqual(analyze([removed(4, '    let name = user?.name ?? "Guest"'), added(4, '    let name = user.name')]), ['REMOVED_GUARD']);
  assert.deepEqual(analyze([removed(4, '    if value != nil {'), added(4, '    if true {')]), ['REMOVED_GUARD']);
});

test('moving a guard let to another line in the same change is not reported as removed', () => {
  assert.deepEqual(analyze([
    removed(4, '    guard let user = session.user else { return }'),
    added(4, '    guard let user = session.user else { return }'),
    added(5, '    log(user)'),
  ]), []);
});

test('adding a force unwrap alone is not read as an added negation', () => {
  assert.deepEqual(analyze([removed(5, '    let name = user.name'), added(5, '    let name = user.name!')]), []);
  assert.deepEqual(analyze([removed(5, '    if ready {'), added(5, '    if !ready {')]), ['BEHAVIOR_CHANGE_PAIR']);
});

test('a one-token comparison or range change is BEHAVIOR_CHANGE_PAIR, including ..< versus ...', () => {
  assert.deepEqual(analyze([removed(7, '    if count > limit {'), added(7, '    if count >= limit {')]), ['BEHAVIOR_CHANGE_PAIR']);
  const range = groupHunks([removed(7, '    for index in 0..<items.count {'), added(7, '    for index in 0...items.count {')]);
  const findings = analyzeHunk(range[0], { language: 'swift', isTest: false, fileChanges: [] });
  assert.deepEqual(findings.map((finding) => finding.rule), ['BEHAVIOR_CHANGE_PAIR']);
  assert.match(findings[0].message, /range changed from `\.\.<` to `\.\.\.`/);
});

test('removing await, do/catch, defer, an observer or a timer invalidation is reported', () => {
  assert.deepEqual(analyze([removed(3, '    let feed = await api.load()'), added(3, '    let feed = api.load()')]), ['REMOVED_AWAIT']);
  assert.deepEqual(analyze([
    removed(3, '    do {'), removed(4, '        try store.save(feed)'), removed(5, '    } catch {'), removed(6, '        report(error)'), removed(7, '    }'),
    added(3, '    try? store.save(feed)'),
  ]).filter((rule, index, rules) => rules.indexOf(rule) === index), ['REMOVED_ERROR_HANDLING']);
  assert.deepEqual(analyze([removed(3, '    defer { lock.unlock() }'), added(3, '    work()')]), ['REMOVED_CLEANUP']);
  assert.deepEqual(analyze([removed(3, '    NotificationCenter.default.removeObserver(self)'), added(3, '    reset()')]), ['REMOVED_CLEANUP']);
  assert.deepEqual(analyze([removed(3, '    timer.invalidate()'), added(3, '    reset()')]), ['REMOVED_CLEANUP']);
});

test('removing the observer together with its setup is a feature removal, not a leak', () => {
  assert.deepEqual(analyze([
    removed(3, '    NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: .didSync, object: nil)'),
    removed(4, '    NotificationCenter.default.removeObserver(self)'),
    added(3, '    reset()'),
  ]), []);
});

test('a guard that returned early and was replaced by plain code is REMOVED_EARLY_EXIT or REMOVED_GUARD, not silent', () => {
  const rules = analyze([removed(3, '    guard !items.isEmpty else { return }'), added(3, '    render(items)')]);
  assert.ok(rules.includes('REMOVED_GUARD') || rules.includes('REMOVED_EARLY_EXIT'), rules.join(','));
});

test('Swift func signatures: throws, async, parameters and return type are contract changes', () => {
  assert.deepEqual(parseSignature('    public func load(id: Int) async throws -> User {', 'swift'), {
    name: 'load', kind: 'function', params: 'id:Int', returnType: 'User', isAsync: true, throws: true, exported: true,
  });
  const change = (before, after) => analyze([removed(5, before), added(5, after)]);
  assert.deepEqual(change('func load(id: Int) async -> User {', 'func load(id: Int) async throws -> User {'), ['SIGNATURE_CHANGED']);
  assert.deepEqual(change('func load(id: Int) -> User {', 'func load(id: Int) async -> User {'), ['SIGNATURE_CHANGED']);
  assert.deepEqual(change('func load(id: Int) -> User {', 'func load(id: String) -> User {'), ['SIGNATURE_CHANGED']);
  assert.deepEqual(change('func load(id: Int) -> User {', 'func load(id: Int) -> User? {'), ['SIGNATURE_CHANGED']);
  assert.deepEqual(change('func load(id: Int) -> User {', 'func load(id: Int) -> User {'), []);
});

test('only public and open Swift declarations count as removed exports', () => {
  const body = (head) => [removed(10, head), removed(11, '        return cache[id]'), removed(12, '    }'), removed(13, '')];
  assert.deepEqual(analyze(body('    public func load(id: Int) -> User? {')), ['SIGNATURE_CHANGED']);
  assert.deepEqual(analyze(body('    open func load(id: Int) -> User? {')), ['SIGNATURE_CHANGED']);
  assert.deepEqual(analyze(body('    func load(id: Int) -> User? {')), []);
  assert.deepEqual(analyze(body('    private func load(id: Int) -> User? {')), []);
});

test('a whole deleted Swift function or type is not a regression signal on its own', () => {
  assert.equal(isWholeDeclarationRemoval(groupHunks([
    removed(1, '    func refresh() async throws {'), removed(2, '        guard let id = current else { return }'), removed(3, '        try await sync(id)'), removed(4, '    }'),
  ])[0]), true);
  assert.equal(isWholeDeclarationRemoval(groupHunks([
    removed(1, 'struct Feed {'), removed(2, '    var items: [Item]'), removed(3, '    var title: String'), removed(4, '}'),
  ])[0]), true);
});

test('Swift macros and directives are code, not comments', () => {
  assert.equal(isCommentLine('    #expect(total == 3)'), false);
  assert.equal(isCommentLine('#if DEBUG'), false);
  assert.equal(isCommentLine('    #require(user != nil)'), false);
  assert.equal(isCommentLine('# a python comment'), true);
  assert.equal(isCommentLine('// swift comment'), true);
  assert.equal(isCommentLine('/// doc comment'), true);
});

test('XCTest and Swift Testing: removed assertions and disabled tests are reported only in test files', () => {
  assert.deepEqual(analyze([removed(8, '        XCTAssertEqual(feed.count, 3)'), added(8, '        _ = feed.count')], true), ['REMOVED_TEST_ASSERTION']);
  assert.deepEqual(analyze([removed(8, '        XCTAssertNil(error)'), added(8, '        // XCTAssertNil(error)')], true), ['REMOVED_TEST_ASSERTION']);
  assert.deepEqual(analyze([removed(8, '        #expect(feed.count == 3)'), added(8, '        _ = feed.count')], true), ['REMOVED_TEST_ASSERTION']);
  assert.deepEqual(analyze([removed(8, '        try #require(feed.first)'), added(8, '        _ = feed.first')], true), ['REMOVED_TEST_ASSERTION']);
  assert.deepEqual(analyze([added(8, '        try XCTSkipIf(true, "flaky")')], true), ['TEST_DISABLED']);
  assert.deepEqual(analyze([added(8, '    @Test(.disabled("flaky")) func loadsFeed() async {')], true), ['TEST_DISABLED']);
  assert.deepEqual(analyze([added(8, '    @Suite(.tags(.network), .disabled("offline")) struct FeedTests {')], true), ['TEST_DISABLED']);
  assert.deepEqual(analyze([added(8, '    @Test("loads the feed") func loadsFeed() async {')], true), []);
  assert.deepEqual(analyze([removed(8, '        XCTAssertEqual(feed.count, 3)'), added(8, '        _ = feed.count')], false), []);
});

test('a Swift diff goes through the whole scan with Swift coverage, test patterns and excludes applied', () => {
  const config = loadConfig(fileURLToPath(new URL('../config.json', import.meta.url)));
  const collected = {
    files: [
      { path: 'Sources/App/Feed.swift', status: 'modified', changes: [removed(4, '    guard let user = session.user else { return }'), added(4, '    let user = session.user!')] },
      { path: 'Tests/AppTests/FeedTests.swift', status: 'modified', changes: [removed(9, '        XCTAssertEqual(a, b)'), added(9, '        _ = a')] },
      { path: 'Sources/App/Info.plist', status: 'modified', changes: [added(2, '<key>NSAllowsArbitraryLoads</key>')] },
    ],
  };
  const report = scanCollected(collected, config);
  assert.deepEqual(report.repository_type, ['swift']);
  assert.deepEqual(report.script_findings.map((finding) => `${finding.file}:${finding.rule}`), [
    'Sources/App/Feed.swift:REMOVED_GUARD',
    'Tests/AppTests/FeedTests.swift:REMOVED_TEST_ASSERTION',
  ]);
  assert.deepEqual(report.coverage.checked, { Swift: 2 });
  assert.deepEqual(report.coverage.unchecked, []);
  assert.equal(report.signals.testFilesChanged, 1);
});
