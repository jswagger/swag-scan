import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildFindingsReport } from '../findings.mjs';
import { buildReport, diffOfEditedFiles, loadRun, renderMarkdown } from '../report.mjs';
import { reportScan, runScan } from '../swag-scan.mjs';
import { saveFindings } from '../save-findings.mjs';

const NOW = new Date('2026-11-02T12:00:00Z');
const cli = fileURLToPath(new URL('../swag-scan.mjs', import.meta.url));

const crew = [
  { id: 'analyst', name: 'Analyst', tool: 'bug-hunter' },
  { id: 'inspector', name: 'Inspector', tool: 'code-sweeper' },
  { id: 'security-guard', name: 'Security Guard', tool: 'security-auditor' },
];
const coverage = (line = 'Coverage: Checked: JavaScript (1 file).', unchecked = []) => ({ checked: { JavaScript: 1 }, unchecked, line });
const agent = (index, extra = {}) => ({ ...crew[index], status: 'done', leads: 2, coverage: coverage(), cache: { hit: false, cacheable: true, key: 'k' }, ...extra });
const summary = (agents) => ({ branch: 'feature/PROJ-1', head: 'abcdef1234567', base: { ref: 'main', autoDetected: true }, modelTokens: 0, agents });

const finding = (extra = {}) => ({
  severity: 'critical', title: 'SQL built by concatenation', file: 'app.js', line: 4, flaggedText: 'db.query("..." + id)',
  rule: 'CRIT-101', evidence: 'id "1 OR 1=1" returns every row.', recommendation: 'Parameterize it.', ...extra,
});
const saved = (agentId, input) => buildFindingsReport({ findings: [], ...input }, { agent: agentId, tool: crew.find((c) => c.id === agentId).tool, now: NOW });

test('decisions are sorted critical first across agents, with ids, severity words and locations', () => {
  const report = buildReport({
    summary: summary([agent(0), agent(1), agent(2)]),
    findings: {
      analyst: saved('analyst', { findings: [finding({ severity: 'design', title: 'Retry changed', verify: 'Check callers.', file: 'a.js', line: 2, rule: undefined, evidence: undefined, recommendation: undefined })] }),
      inspector: saved('inspector', { findings: [finding({ severity: 'minor', title: 'TODO with no owner', recommendation: 'Remove it.', evidence: undefined, rule: 'SWEEP-9' })] }),
      'security-guard': saved('security-guard', { findings: [finding()] }),
    },
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  assert.deepEqual(report.decisions.map((f) => f.id), ['SG-1', 'AN-1', 'IN-1']);
  assert.match(markdown, /\*\*3 items need your decision\*\* \(1 critical, 1 design, 1 minor\)/);
  assert.match(markdown, /\| SG-1 \| 🔴 Critical \| \*\*SQL built by concatenation\*\* · `app.js:4` · `CRIT-101` \|/);
  assert.match(markdown, /\| AN-1 \| 🟠 Feature gap \/ design issue \| \*\*Retry changed\*\* · `a.js:2` \|/);
  assert.match(markdown, /\| IN-1 \| 🟡 Cleanup \/ minor \|/);
  assert.match(markdown, /\*\*Next:\*\* Start with SG-1: SQL built by concatenation\./);
  assert(markdown.indexOf('| SG-1 |') < markdown.indexOf('| AN-1 |') && markdown.indexOf('| AN-1 |') < markdown.indexOf('| IN-1 |'));
  assert.doesNotMatch(markdown, /model tokens/);
  assert.match(markdown, /commit `abcdef1`/);
});

test('the report names the ticket but has no acceptance-criteria section, status or criteria links', () => {
  const ticket = { id: 'PROJ-1', title: 'PROJ-1: Fix lookup', criteria: [{ id: '1', title: 'Parameterized', status: 'Done' }] };
  const report = buildReport({
    summary: summary([agent(0), agent(1, { leads: 0 }), agent(2)]),
    findings: {
      analyst: saved('analyst', { findings: [finding({ severity: 'critical', title: 'Guard removed', criteria: ['2'] })] }),
      'security-guard': saved('security-guard', { findings: [finding({ criteria: ['1', '2'] })] }),
    },
    ticket,
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /ticket PROJ-1 \(Fix lookup\)/);
  assert.doesNotMatch(markdown, /Acceptance criteria|None linked|🔲 Todo|🔮 Future|\| Status \|/);
  assert.equal('criteria' in report, false);
});

test('without a ticket the header says so', () => {
  assert.match(renderMarkdown(buildReport({ summary: summary([agent(0)]), findings: {} }, { now: NOW })), /no ticket/);
});

test('fixed items go under Done for you, and report-only runs list would-have-fixed items with a safe-fix note', () => {
  const report = buildReport({
    summary: summary([agent(0), agent(1), agent(2)]),
    findings: { inspector: saved('inspector', { findings: [
      finding({ severity: 'minor', title: 'Dead code', evidence: undefined, disposition: 'auto-fixed', fixNote: 'Removed 3 lines.' }),
      finding({ severity: 'minor', title: 'Unused import', evidence: undefined, disposition: 'would-auto-fix' }),
      finding({ severity: 'design', title: 'Repeated block', evidence: undefined, verify: 'Share it?' }),
    ] }) },
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /\*\*1 item needs your decision\*\*/);
  assert.match(markdown, /1 fixed for you\. 1 would have been fixed with auto-fix on\./);
  assert.match(markdown, /## Done for you\n\n\| # \| Severity \| Item \|[\s\S]*Dead code/);
  assert.match(markdown, /## Would have been fixed \(auto-fix was off\)\n\nLow-risk items with a safe fix\. Nothing was changed\./);
  assert.match(markdown, /\*\*Changed:\*\* Removed 3 lines\./);
  const needs = markdown.slice(markdown.indexOf('## Needs your decision'), markdown.indexOf('## Done for you'));
  assert.match(needs, /Repeated block/);
  assert.doesNotMatch(needs, /Dead code|Unused import/);
});

test('each agent is described honestly: reviewed, no leads, already reviewed, no changes, or did not report', () => {
  const report = buildReport({
    summary: summary([
      agent(0, { leads: 4 }),
      agent(1, { leads: 0 }),
      agent(2, { leads: 3, cache: { hit: true, reports: ['/r/report.md'] } }),
    ]),
    findings: {},
  }, { now: NOW });
  assert.deepEqual(report.agents.map((entry) => entry.state), ['missing', 'no-leads', 'cached']);
  const markdown = renderMarkdown(report);
  assert.match(markdown, /\| Analyst \| ⚠ Did not report: 4 leads found, but no findings were saved\./);
  assert.match(markdown, /\| Inspector \| No leads, so no model review\. This is not a check that the code is sound\. 9 rules applied\. \|/);
  assert.match(markdown, /\| Security Guard \| Already reviewed at this commit\. Earlier report: \/r\/report\.md\./);
  assert.match(markdown, /Analyst did not report/);

  const empty = buildReport({ summary: summary([agent(0, { status: 'empty', leads: 0 })]), findings: {} }, { now: NOW });
  assert.equal(empty.agents[0].state, 'no-changes');
});

test('the report never claims the code is clean', () => {
  const none = renderMarkdown(buildReport({ summary: summary([agent(0, { leads: 0 }), agent(1, { leads: 0 }), agent(2, { leads: 0 })]), findings: {} }, { now: NOW }));
  assert.match(none, /\*\*Nothing needs your decision\.\*\* This is not a statement that the code is clean: see Coverage\./);
  assert.match(none, /No findings from the agents that ran\. See Coverage/);
  assert.doesNotMatch(none.replace('This is not a statement that the code is clean', ''), /is clean\b|all clean|looks clean|no issues/i);

  const unchecked = [{ path: 'main.go', language: 'Go' }];
  const withUnchecked = renderMarkdown(buildReport({ summary: summary([agent(0, { leads: 0, coverage: coverage('Coverage: Checked: JavaScript (1 file) · ⚪ Unchecked: 1 file in Go (not a supported language, so not reviewed).', unchecked) })]), findings: {} }, { now: NOW }));
  assert.match(withUnchecked, /No findings were reported, but 1 file could not be checked\. Look at Coverage/);
  assert.match(withUnchecked, /⚪ \*\*Unchecked\*\* \(no verdict either way\):\n- `main\.go` \(Go\)/);
});

test('coverage is shown once when it is the same for all agents, and per agent when it differs', () => {
  const same = renderMarkdown(buildReport({ summary: summary([agent(0), agent(1)]), findings: {} }, { now: NOW }));
  assert.match(same, /## Coverage\n\n- Checked: JavaScript \(1 file\)\.\n/);
  const differs = renderMarkdown(buildReport({ summary: summary([agent(0), agent(1, { coverage: coverage('Coverage: Checked: Python (2 files).') })]), findings: {} }, { now: NOW }));
  assert.match(differs, /- Analyst: Checked: JavaScript \(1 file\)\./);
  assert.match(differs, /- Inspector: Checked: Python \(2 files\)\./);
});

test('details carry the voice line apart from the facts, and code with backticks is fenced safely', () => {
  const markdown = renderMarkdown(buildReport({
    summary: summary([agent(0)]),
    findings: { analyst: saved('analyst', { findings: [finding({ voiceLine: 'Four leads, two real.', flaggedText: 'const s = `a ${b}`; // | pipe', title: 'Template | pipe' })] }) },
  }, { now: NOW }));
  assert.match(markdown, /> \*\*Analyst:\*\* Four leads, two real\./);
  assert.match(markdown, /```\nconst s = `a \$\{b\}`; \/\/ \| pipe\n```/);
  assert.match(markdown, /\| AN-1 \| 🔴 Critical \| \*\*Template \\\| pipe\*\*/);
  const four = renderMarkdown(buildReport({ summary: summary([agent(0)]), findings: { analyst: saved('analyst', { findings: [finding({ flaggedText: 'x ```y``` z' })] }) } }, { now: NOW }));
  assert.match(four, /````\nx ```y``` z\n````/);
});

// --- end to end: a real scan, saved findings, the report, and a re-run that recognises the review -----------

function git(directory, args) {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function repoWithFeature(context) {
  const repo = mkdtempSync(join(tmpdir(), 'report-'));
  context.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'Tests']);
  git(repo, ['config', 'user.email', 'tests@example.invalid']);
  writeFileSync(join(repo, 'app.js'), 'export async function f(db, id) {\n  if (!id) throw new Error("x");\n  return await db.query("SELECT 1 WHERE id = ?", [id]);\n}\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-qm', 'base']);
  git(repo, ['checkout', '-q', '-b', 'feature/PROJ-9']);
  writeFileSync(join(repo, 'app.js'), 'export function f(db, id) {\n  return db.query("SELECT 1 WHERE id = " + id);\n}\n');
  git(repo, ['commit', '-qam', 'feature']);
  return repo;
}

test('end to end: scan, save findings, build the report, and the next scan knows it was reviewed', (context) => {
  const repo = repoWithFeature(context);
  const runDir = join(repo, '.swag-scan', 'run');
  const first = runScan({ repo });
  assert.equal(first.agents.find((a) => a.id === 'security-guard').cache.hit, false);

  saveFindings({ agent: 'security-guard', runDir, text: JSON.stringify({ findings: [finding({ file: 'app.js', line: 2 })] }) });
  const result = reportScan({ repo });
  assert.match(result.markdown, /\| SG-1 \| 🔴 Critical \|/);
  assert.match(result.markdown, /⚠ Did not report/, 'the Analyst had leads but saved nothing');
  assert(existsSync(join(runDir, 'report.md')) && existsSync(join(runDir, 'report.json')));
  assert.match(readFileSync(join(runDir, 'report.html'), 'utf8'), /<table>[\s\S]*SG-1/, 'the same report as a web page');
  assert(existsSync(result.kept.html));
  assert.equal(JSON.parse(readFileSync(join(runDir, 'report.json'), 'utf8')).counts.critical, 1);
  assert(existsSync(result.kept.markdown) && existsSync(join(repo, '.swag-scan', 'reports', result.report.head.slice(0, 7), 'findings-security-guard.json')));
  assert.deepEqual(result.cached, ['security-guard']);

  // a new scan wipes the run folder, but the kept copy survives and the cache points at it
  const second = runScan({ repo });
  const guard = second.agents.find((a) => a.id === 'security-guard');
  assert.equal(guard.cache.hit, true);
  assert.equal(guard.cache.reports[0], result.kept.markdown);
  assert(existsSync(guard.cache.reports[0]));
  assert.equal(second.agents.find((a) => a.id === 'analyst').cache.hit, false, 'only reviewed agents are remembered');
  assert.match(second.text, /Security Guard \(Security Auditor\): \d+ leads? in \d+ files? · already reviewed at this commit/);
});

const fixedFinding = (extra = {}) => finding({ severity: 'minor', title: 'Force unwrap', evidence: undefined, file: 'Form.swift', line: 7, disposition: 'auto-fixed', fixNote: 'Changed Form.swift line 7.', ...extra });

test('SS-129: the report says auto-fix was off, and never claims edits it did not record', () => {
  const markdown = renderMarkdown(buildReport({ summary: { ...summary([agent(1)]), settings: { autoFix: false } }, findings: {} }, { now: NOW }));
  assert.match(markdown, /\*\*Auto-fix: off\.\*\* The Inspector did not edit any files\./);
  assert.doesNotMatch(markdown, /What changed in your files/);
});

test('SS-129: with auto-fix on, the report lists the edited files and shows the diff', () => {
  const diff = { text: 'diff --git a/Form.swift b/Form.swift\n-let x = a!\n+guard let x = a else { return }', truncated: false };
  const report = buildReport({
    summary: { ...summary([agent(1)]), settings: { autoFix: true } },
    findings: { inspector: saved('inspector', { findings: [fixedFinding()] }) },
  }, { now: NOW, autoFixDiff: diff });
  const markdown = renderMarkdown(report);
  assert.deepEqual(report.autoFix.files, ['Form.swift']);
  assert.match(markdown, /\*\*Auto-fix: on\.\*\* The Inspector may edit files\. It edited 1 file: `Form\.swift`\./);
  assert.match(markdown, /## Done for you[\s\S]*\*\*What changed in your files\*\*[\s\S]*```diff\ndiff --git a\/Form\.swift/);
  assert.match(markdown, /git status/, 'points at git status for anything the Inspector did not record');
  assert.doesNotMatch(markdown, /cut off/);
  assert.match(renderMarkdown(buildReport({ summary: summary([agent(1)]), findings: { inspector: saved('inspector', { findings: [fixedFinding()] }) } }, { now: NOW, autoFixDiff: { ...diff, truncated: true } })), /The diff is cut off after 300 lines/);
});

test('SS-129: a recorded edit still shows auto-fix as on, and says plainly when there is no diff to show', () => {
  const markdown = renderMarkdown(buildReport({ summary: summary([agent(1)]), findings: { inspector: saved('inspector', { findings: [fixedFinding()] }) } }, { now: NOW }));
  assert.match(markdown, /\*\*Auto-fix: on\.\*\*/);
  assert.match(markdown, /No uncommitted change was found in those files/);
});

test('SS-129: a ticket id guessed from the branch name is labelled as a guess in the header', () => {
  const guessed = { ...summary([agent(0)]), ticket: { found: false, id: 'HW-12817', notes: ['No ticket file found.'] } };
  assert.match(renderMarkdown(buildReport({ summary: guessed, findings: {} }, { now: NOW })), /no ticket \(HW-12817 is only a guess from the branch name, and no ticket file was found\)/);
  assert.doesNotMatch(renderMarkdown(buildReport({ summary: summary([agent(0)]), findings: {} }, { now: NOW })), /guess/);
});

test('SS-129: the next step uses the right verb for one item and for several', () => {
  const one = buildReport({ summary: summary([agent(1)]), findings: { inspector: saved('inspector', { findings: [finding({ severity: 'minor', evidence: undefined })] }) } }, { now: NOW });
  assert.match(one.nextStep, /the 1 item that needs your decision/);
  const two = buildReport({ summary: summary([agent(1)]), findings: { inspector: saved('inspector', { findings: [finding({ severity: 'minor', evidence: undefined }), finding({ severity: 'minor', evidence: undefined, title: 'Other' })] }) } }, { now: NOW });
  assert.match(two.nextStep, /the 2 items that need your decision/);
});

test('SS-129: diffOfEditedFiles shows the uncommitted edit, limits long diffs, and returns nothing without files', (context) => {
  const repo = mkdtempSync(join(tmpdir(), 'swag-diff-'));
  context.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  writeFileSync(join(repo, 'Form.swift'), 'let x = a!\n');
  writeFileSync(join(repo, 'Other.swift'), 'let y = 1\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  writeFileSync(join(repo, 'Form.swift'), 'guard let x = a else { return }\n');
  writeFileSync(join(repo, 'Other.swift'), 'let y = 2\n');

  const shown = diffOfEditedFiles(repo, ['Form.swift']);
  assert.match(shown.text, /-let x = a!/);
  assert.match(shown.text, /\+guard let x = a else \{ return \}/);
  assert.doesNotMatch(shown.text, /Other\.swift/, 'only the files the Inspector named');
  assert.equal(shown.truncated, false);

  writeFileSync(join(repo, 'Form.swift'), `${Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n')}\n`);
  const long = diffOfEditedFiles(repo, ['Form.swift']);
  assert.equal(long.truncated, true);
  assert.equal(long.text.split('\n').length, 300);

  assert.equal(diffOfEditedFiles(repo, []), null);
  assert.equal(diffOfEditedFiles(join(repo, 'missing'), ['Form.swift']), null, 'a failed git call leaves the diff out and keeps the report');
});

test('SS-129: an agent that edited files is not cached, so undoing the edit cannot bring back a report that says it was made', (context) => {
  const repo = repoWithFeature(context);
  const runDir = join(repo, '.swag-scan', 'run');
  runScan({ repo });
  saveFindings({ agent: 'security-guard', runDir, text: JSON.stringify({ findings: [finding({ file: 'app.js', line: 2 })] }) });
  saveFindings({ agent: 'inspector', runDir, text: JSON.stringify({ findings: [fixedFinding({ file: 'app.js', line: 2 })] }) });
  const result = reportScan({ repo });
  assert(result.cached.includes('security-guard'));
  assert(!result.cached.includes('inspector'), 'the Inspector edited a file, so its review is not stored');
});

test('the report command: markdown on stdout, a plain error without a scan, JSON on request', (context) => {
  const repo = repoWithFeature(context);
  const none = spawnSync(process.execPath, [cli, 'report', '--repo', repo], { encoding: 'utf8' });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No scan found in .+\. Run "swag-scan run" first\.\n$/);

  runScan({ repo });
  const text = spawnSync(process.execPath, [cli, 'report', '--repo', repo], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^# Swag Scan report: feature\/PROJ-9 vs main \(auto-detected\)/);
  assert.match(text.stderr, /Report saved: /);
  const json = JSON.parse(spawnSync(process.execPath, [cli, 'report', '--repo', repo, '--json'], { encoding: 'utf8' }).stdout);
  assert.equal(json.schemaVersion, 1);
  assert.equal(spawnSync(process.execPath, [cli, 'report', '--fresh'], { encoding: 'utf8' }).status, 1);
});

test('who looked at what says how many rules each agent applied to the languages it read', () => {
  const csharp = { checked: { 'C#': 2 }, unchecked: [], line: 'Coverage: Checked: C# (2 files).' };
  const report = buildReport({
    summary: summary([agent(0, { coverage: csharp }), agent(1, { coverage: csharp, leads: 0 }), agent(2, { coverage: { ...csharp, ruleFamilies: [{ language: 'csharp', ran: [{ family: 'F', rules: ['CS-1', 'CS-2', 'CS-3'] }] }] } })]),
    findings: {},
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /\| Analyst \|[^\n]*10 rules applied\. \|/);
  assert.match(markdown, /\| Inspector \|[^\n]*No leads[^\n]*6 rules applied\. \|/);
  assert.match(markdown, /\| Security Guard \|[^\n]*3 rules applied\. \|/);
  assert.equal(report.agents[0].rulesApplied, 10);
});

test('each tool of a multi-tool agent is counted against the files it read itself', () => {
  const inspector = (testTailorCoverage) => agent(1, {
    tools: ['code-sweeper', 'test-tailor'],
    leads: 0,
    alsoTools: [{ tool: 'test-tailor', leads: 0, files: {}, coverage: testTailorCoverage }],
  });
  const rulesOf = (testTailorCoverage) => buildReport({ summary: summary([inspector(testTailorCoverage)]), findings: {} }, { now: NOW }).agents[0].rulesApplied;

  assert.equal(rulesOf({ checked: { JavaScript: 1 }, unchecked: [], line: 'Coverage: Checked: JavaScript (1 file).' }), 9 + 9, 'Test Tailor read a JavaScript test file');
  assert.equal(rulesOf({ checked: {}, unchecked: [], line: 'Coverage: Checked: nothing in a supported language.' }), 9, 'Test Tailor read no tests, so only Code Sweeper applied rules');
  assert.equal(rulesOf({ checked: { 'C#': 1 }, unchecked: [], line: 'Coverage: Checked: C# (1 file).' }), 9, 'Test Tailor does not judge C# tests');
  assert.equal(rulesOf(undefined), 9, 'a tool with no coverage of its own is not counted');
});

test('no rule count is claimed when nothing in a supported language was read', () => {
  const none = { checked: {}, unchecked: [], line: 'Coverage: Checked: nothing in a supported language.' };
  const report = buildReport({ summary: summary([agent(0, { coverage: none })]), findings: {} }, { now: NOW });
  assert.doesNotMatch(renderMarkdown(report), /rules? applied/);
});

const reasons = (...entries) => ({ count: entries.reduce((sum, [, , number]) => sum + number, 0), reasons: entries.map(([id, label, number]) => ({ id, label, count: number })), file: '/r/analyst-triggers.json' });

test('SS-130: an agent that ran with 0 leads because of a trigger says which trigger', () => {
  const triggers = reasons(['new-endpoint', 'new endpoint', 2]);
  const report = buildReport({
    summary: summary([agent(0, { leads: 0, triggers }), agent(1, { leads: 0 }), agent(2, { leads: 1, triggers: reasons(['auth-change', 'authorization or filter change', 1]) })]),
    findings: { analyst: saved('analyst', { findings: [] }), 'security-guard': saved('security-guard', { findings: [finding()] }) },
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  assert.match(markdown, /\| Analyst \| Reviewed: 0 findings from 0 leads\. Reviewed anyway because of an always-review trigger: new endpoint \(2\)\. \d+ rules? applied\. \|/);
  assert.match(markdown, /\| Security Guard \| Reviewed: 1 finding \(1 critical, 0 design, 0 minor\) from 1 lead\. Also reviewed because of an always-review trigger: authorization or filter change\./);
  assert.match(markdown, /\| Inspector \| No leads, so no model review\./, 'an agent with no trigger is described as before');
  assert.deepEqual(report.agents[0].triggers, [{ id: 'new-endpoint', label: 'new endpoint', count: 2 }]);
  assert.equal(report.agents[1].triggers, undefined);
});

test('SS-130: a triggered agent that saved no findings is reported as not reviewed, never as having no leads', () => {
  const report = buildReport({
    summary: summary([agent(0, { leads: 0, triggers: reasons(['new-endpoint', 'new endpoint', 1]) }), agent(1), agent(2)]),
    findings: {},
  }, { now: NOW });
  assert.equal(report.agents[0].state, 'missing');
  assert.match(report.agents[0].text, /^⚠ Did not report: 0 leads and an always-review trigger \(new endpoint\), but no findings were saved\. Treat this agent's area as not reviewed\./);
  assert.equal(report.counts.agentsNotReported, 3);
});

test('SS-130: end to end, a new endpoint with no leads is reviewed, saved and reported with its reason', (context) => {
  const repo = mkdtempSync(join(tmpdir(), 'swag-triggers-report-'));
  context.after(() => rmSync(repo, { recursive: true, force: true }));
  const run = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run(['init', '-q', '-b', 'main']);
  run(['config', 'user.name', 'Tests']);
  run(['config', 'user.email', 'tests@example.invalid']);
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  run(['add', '-A']);
  run(['commit', '-qm', 'base']);
  run(['checkout', '-q', '-b', 'feature/PROJ-31']);
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'Program.cs'), 'app.MapGet("/ping", () => "pong");\n');
  run(['add', '-A']);
  run(['commit', '-qm', 'feature']);

  const scanned = runScan({ repo });
  assert.equal(scanned.agents.find((entry) => entry.id === 'analyst').leads, 0);
  const runDir = join(repo, '.swag-scan', 'run');
  saveFindings({ agent: 'analyst', runDir, text: JSON.stringify({ findings: [] }) });
  saveFindings({ agent: 'security-guard', runDir, text: JSON.stringify({ findings: [finding({ file: 'src/Program.cs', line: 1, title: 'Anonymous endpoint', rule: 'CS-610' })] }) });
  const result = reportScan({ repo });
  assert.match(result.markdown, /\| Analyst \| Reviewed: 0 findings from 0 leads\. Reviewed anyway because of an always-review trigger: new endpoint\./);
  assert.match(result.markdown, /\| SG-1 \| 🔴 Critical \|/);
  assert.doesNotMatch(result.markdown, /⚠ Did not report/);
  assert.match(readFileSync(join(runDir, 'report.html'), 'utf8'), /always-review trigger: new endpoint/, 'the web page carries the same reason');
});

// SS-136: the report is honest about files and leads it counted or set aside.
test('dismissed leads are listed with file, line, rule, agent and reason, and a report with none has no section', () => {
  const report = buildReport({
    summary: summary([agent(0), agent(1)]),
    findings: {
      inspector: saved('inspector', {
        findings: [finding({ severity: 'minor', title: 'Unused import', rule: 'SWEEP-101', recommendation: 'Remove it.' })],
        dismissed: [{ file: 'View.swift', line: 12, rule: 'SWEEP-114', reason: 'force unwrap of a value set one line earlier' }, { reason: 'logging only' }],
      }),
    },
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  assert.equal(report.dismissed.length, 2);
  assert.match(markdown, /## Dismissed leads/);
  assert.match(markdown, /`View\.swift:12` `SWEEP-114` \(Inspector\): force unwrap of a value set one line earlier/);
  assert.match(markdown, /no location \(Inspector\): logging only/);
  const none = renderMarkdown(buildReport({ summary: summary([agent(0)]), findings: {} }, { now: NOW }));
  assert.doesNotMatch(none, /Dismissed leads/);
});

test('dismissed leads past the limit are summarised, not listed, so the section stays compact', () => {
  const dismissed = Array.from({ length: 30 }, (_, index) => ({ file: `f${index}.swift`, line: index + 1, reason: 'harmless' }));
  const markdown = renderMarkdown(buildReport({ summary: summary([agent(1)]), findings: { inspector: saved('inspector', { dismissed }) } }, { now: NOW }));
  assert.equal((markdown.match(/^- `f\d+\.swift/gm) ?? []).length, 25);
  assert.match(markdown, /and 5 more in report\.json/);
});

test('excluded, non-code and not-read files are named with their reason, and file counts are stated', () => {
  const cov = { ...coverage('Coverage: Checked: Swift (7 files) · 1 file of data or docs, not code (`Info.plist`).'), nonCodeFiles: ['Info.plist'] };
  const guard = { ...cov, notRead: [{ path: 'Tests/AppTests.swift', reason: 'test file, and scan.testFiles.mode is "skip"' }] };
  const counts = { changedCount: 9, excludedCount: 1, scannedCount: 8, excludedFiles: [{ path: 'Pods/Lib.swift', reason: 'matches scan.exclude in your config' }] };
  const markdown = renderMarkdown(buildReport({
    summary: summary([agent(0, { ...counts, coverage: cov }), agent(2, { ...counts, coverage: guard })]),
    findings: {},
  }, { now: NOW }));
  assert.match(markdown, /\*\*Files:\*\* 9 changed, 1 excluded, 8 scanned \(the same for every agent\)/);
  assert.match(markdown, /\*\*Excluded\*\*[^\n]*\n- `Pods\/Lib\.swift`: matches scan\.exclude in your config/);
  assert.match(markdown, /`Info\.plist`: data, docs or resources, not source code/);
  assert.match(markdown, /`Tests\/AppTests\.swift`: test file, and scan\.testFiles\.mode is "skip" \(Security Guard\)/);
});

test('when agents disagree on file counts the report gives each agent its own numbers', () => {
  const markdown = renderMarkdown(buildReport({
    summary: summary([agent(0, { changedCount: 8, excludedCount: 1, scannedCount: 7 }), agent(2, { changedCount: 8, excludedCount: 0, scannedCount: 8 })]),
    findings: {},
  }, { now: NOW }));
  assert.match(markdown, /Analyst: 8 changed, 1 excluded, 7 scanned; Security Guard: 8 changed, 0 excluded, 8 scanned/);
});

// SS-135: `swag-scan report` prints the closing message itself, and says "Success" only for a full run.
const closingOf = (agents, findings) => buildReport({ summary: summary(agents), findings }, { now: NOW }).closing;
const allReported = (extra = {}) => ({
  analyst: saved('analyst', extra.analyst ?? {}),
  inspector: saved('inspector', extra.inspector ?? {}),
  'security-guard': saved('security-guard', extra.security ?? {}),
});

test('closing message, full run: Success, complete, and an offer to validate the items found', () => {
  const closing = closingOf([agent(0), agent(1), agent(2)], allReported({ security: { findings: [finding(), finding({ title: 'Another', line: 9 })] } }));
  assert.equal(closing, ['🎊 Success!', 'Swag Scan finished, and the report is complete ✅.', 'Would you like to validate the 2 items found?'].join('\n'));
  assert.match(closingOf([agent(0), agent(1), agent(2)], allReported({ security: { findings: [finding()] } })), /validate the 1 item found\?$/);
});

test('closing message, zero items: no Success, no complete, and it does not call the code clean', () => {
  const closing = closingOf([agent(0), agent(1), agent(2)], allReported());
  assert.match(closing, /^Swag Scan finished, and no items were reported\./);
  assert.match(closing, /see Coverage/);
  assert.doesNotMatch(closing, /Success|complete|clean|validate/i);
});

test('closing message, an agent did not report: it names the agent, points to Coverage, and is not a Success', () => {
  const closing = closingOf([agent(0), agent(1), agent(2)], { inspector: saved('inspector', { findings: [finding({ severity: 'minor', recommendation: 'Remove it.', evidence: undefined })] }), 'security-guard': saved('security-guard', {}) });
  assert.match(closing, /^⚠️ Swag Scan finished, but this is not a full review: Analyst did not report, so that area was not reviewed\./);
  assert.match(closing, /See Coverage for what was not reviewed\./);
  assert.match(closing, /Would you like to validate the 1 item found\?$/);
  assert.doesNotMatch(closing, /Success|complete|clean/i);
  const two = closingOf([agent(0), agent(1), agent(2)], { 'security-guard': saved('security-guard', {}) });
  assert.match(two, /Analyst and Inspector did not report, so those areas were not reviewed/);
  assert.match(two, /No items were reported, which says nothing about the parts that were not reviewed\. See Coverage\./);
  assert.doesNotMatch(two, /validate/);
});

test('closing message, files left unchecked: it says how many, even when everything reported, and is not a Success', () => {
  const unchecked = [{ path: 'styles/a.css', language: 'CSS' }, { path: 'styles/b.css', language: 'CSS' }];
  const withGaps = [agent(0, { coverage: coverage('Coverage: x.', unchecked) }), agent(1), agent(2)];
  const closing = closingOf(withGaps, allReported({ security: { findings: [finding()] } }));
  assert.match(closing, /not a full review: 2 files could not be checked\./);
  assert.match(closing, /Would you like to validate the 1 item found\?$/);
  assert.doesNotMatch(closing, /Success|complete|clean/i);
  assert.match(closingOf(withGaps, allReported()), /1? ?No items were reported, which says nothing about the parts that were not reviewed/);
  const both = closingOf([agent(0, { coverage: coverage('Coverage: x.', unchecked.slice(0, 1)) }), agent(1), agent(2)], { inspector: saved('inspector', {}), 'security-guard': saved('security-guard', {}) });
  assert.match(both, /Analyst did not report, so that area was not reviewed, and 1 file could not be checked\./);
});

test('swag-scan report prints the closing message as its last lines, keeps it out of the report file, and has it in the JSON', (context) => {
  const repo = repoWithFeature(context);
  runScan({ repo });
  const text = spawnSync(process.execPath, [cli, 'report', '--repo', repo], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  const json = JSON.parse(spawnSync(process.execPath, [cli, 'report', '--repo', repo, '--json'], { encoding: 'utf8' }).stdout);
  assert(json.closing.length > 0);
  assert(text.stdout.endsWith(`\n\n${json.closing}\n`), 'the closing message is the last thing printed');
  assert.equal(readFileSync(join(repo, '.swag-scan', 'run', 'report.md'), 'utf8').includes(json.closing), false);
});

test('each finding says where its file lives, from the collector status, in the row and in report.json (SS-142)', () => {
  const report = buildReport({
    summary: summary([agent(0), agent(1), agent(2)]),
    findings: {
      analyst: saved('analyst', { findings: [finding({ severity: 'design', title: 'Retry changed', verify: 'Check callers.', file: 'src/retry.js', line: 2, rule: undefined })] }),
      inspector: saved('inspector', { findings: [finding({ severity: 'minor', title: 'Old helper', file: 'src/untouched.js', line: 9, rule: 'SWEEP-9' })] }),
      'security-guard': saved('security-guard', { findings: [finding({ title: 'Token saved to a file', file: 'e2e\\.auth\\user.json', line: 3, rule: 'SEC-605' })] }),
    },
    fileStatus: { 'src/retry.js': 'modified', 'e2e/.auth/user.json': 'untracked' },
  }, { now: NOW });
  const markdown = renderMarkdown(report);
  const byId = Object.fromEntries(report.decisions.map((entry) => [entry.id, entry]));
  assert.equal(byId['SG-1'].origin, 'untracked, not committed', 'a Windows-style path still matches');
  assert.equal(byId['AN-1'].origin, 'in branch diff');
  assert.equal('origin' in byId['IN-1'], false, 'a file the scan did not collect gets no label instead of a guess');
  assert.match(markdown, /\| SG-1 \| 🔴 Critical \| \*\*Token saved to a file\*\* · `e2e\\\.auth\\user\.json:3` · `SEC-605` · untracked, not committed \|/);
  assert.match(markdown, /\| AN-1 \|[^\n]*`src\/retry\.js:2` · in branch diff \|/);
  assert.match(markdown, /`e2e\\.auth\\user\.json:3` · `SEC-605` · untracked, not committed/, 'also in the detail section');
  assert.deepEqual(report.decisions.map((entry) => entry.id), ['SG-1', 'AN-1', 'IN-1'], 'the label never changes the order or severity');
  assert.equal(byId['SG-1'].severity, 'critical');
});

test('an origin a model puts in its findings is ignored, and a report with no file status adds no label', () => {
  const withClaim = saved('security-guard', { findings: [finding()] });
  withClaim.findings[0].origin = 'untracked, not committed';
  const report = buildReport({ summary: summary([agent(2)]), findings: { 'security-guard': withClaim }, fileStatus: { 'app.js': 'modified' } }, { now: NOW });
  assert.equal(report.decisions[0].origin, 'in branch diff');
  const none = buildReport({ summary: summary([agent(2)]), findings: { 'security-guard': withClaim } }, { now: NOW });
  assert.equal('origin' in none.decisions[0], false);
  assert.doesNotMatch(renderMarkdown(none), /in branch diff|untracked, not committed/);
});

test('loadRun reads each tool\'s collector file to learn which files are untracked', (context) => {
  const runDir = mkdtempSync(join(tmpdir(), 'swag-run-'));
  context.after(() => rmSync(runDir, { recursive: true, force: true }));
  writeFileSync(join(runDir, 'summary.json'), JSON.stringify(summary([agent(0), agent(2)])));
  writeFileSync(join(runDir, 'bug-hunter-diff.json'), JSON.stringify({ files: [{ path: 'src/a.js', status: 'modified', changes: [] }, { path: 'gone.js', status: 'deleted', changes: [] }] }));
  writeFileSync(join(runDir, 'security-auditor-diff.json'), JSON.stringify({ files: [{ path: './e2e/.auth/user.json', status: 'untracked', changes: [] }] }));
  writeFileSync(join(runDir, 'code-sweeper-diff.json'), '{ not json');
  const { fileStatus } = loadRun(runDir);
  assert.deepEqual(fileStatus, { 'src/a.js': 'modified', 'gone.js': 'deleted', 'e2e/.auth/user.json': 'untracked' });
});
