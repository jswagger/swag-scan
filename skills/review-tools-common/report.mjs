// The consolidated, decisions-first report. A script renders it from files the earlier steps saved, so it costs no
// model tokens and gives the same answer every time:
//   .swag-scan/run/summary.json            what the scan found (leads, coverage, cache) and which agents ran
//   .swag-scan/run/findings-<agent>.json   each agent's judged findings (see findings.mjs)
//   .swag-scan/run/ticket-report.json      the ticket's id, source and title, for the report header
// It never says a change is "clean": it says what was reported and what could not be checked.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { storeCache } from './cache.mjs';
import { emit } from './events.mjs';
import { SEVERITIES } from './findings.mjs';
import { rulesApplied } from './rule-catalog.mjs';
import { renderReportHtml } from './report-html.mjs';
import { describeReasons } from './triggers.mjs';

export const REPORT_SCHEMA = 1;
const DISMISSED_LIMIT = 25; // a compact audit list, not a second findings table

const SEVERITY_ORDER = Object.keys(SEVERITIES);
const tag = (severity) => `${SEVERITIES[severity].icon} ${SEVERITIES[severity].label}`;
const plural = (count, word, many = `${word}s`) => `${count} ${count === 1 ? word : many}`;
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim();

function readJson(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
}

const normalizePath = (path) => String(path).replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * SS-142: where each scanned file lives, from the collector's own file status (never from a model). Each tool saved its
 * collector output in the run folder, so this reads those files back: path -> 'added' | 'modified' | 'deleted' | 'untracked'.
 */
function readFileStatuses(runDir, summary) {
  const status = {};
  for (const tool of new Set(summary.agents.flatMap((agent) => agent.tools ?? [agent.tool]).filter(Boolean))) {
    let diff;
    try {
      diff = readJson(join(runDir, `${tool}-diff.json`));
    } catch {
      continue; // an unreadable collector file only means no origin label
    }
    for (const file of diff?.files ?? []) status[normalizePath(file.path)] ??= file.status;
  }
  return status;
}

export function loadRun(runDir) {
  const summary = readJson(join(runDir, 'summary.json'));
  if (!summary) throw new Error(`No scan found in ${runDir}. Run "swag-scan run" first.`);
  const findings = {};
  for (const agent of summary.agents) findings[agent.id] = readJson(join(runDir, `findings-${agent.id}.json`));
  return { summary, findings, ticket: readJson(join(runDir, 'ticket-report.json')), fileStatus: readFileStatuses(runDir, summary) };
}

/** Where a finding's first file lives. Unknown (a file the scan did not collect) gives no label rather than a guess. */
export function originOf(finding, fileStatus = {}) {
  const file = finding.locations?.[0]?.file;
  const status = file ? fileStatus[normalizePath(file)] : undefined;
  if (!status) return undefined;
  return status === 'untracked' ? 'untracked, not committed' : 'in branch diff';
}

/** What each agent did, in one of five honest states. */
function agentState(agent, report) {
  if (agent.status === 'empty') return { state: 'no-changes', text: 'No changes to check.' };
  // SS-130: a change of a kind that always gets a model review (a new endpoint, say) sends the agent even with 0 leads,
  // and the report says which kind, so the reader can tell it from a review of script leads.
  const why = agent.triggers?.count ? describeReasons(agent.triggers.reasons) : '';
  if (report) {
    const { counts } = report;
    const total = report.findings.length;
    const because = why ? ` ${agent.leads > 0 ? 'Also reviewed' : 'Reviewed anyway'} because of an always-review trigger: ${why}.` : '';
    return { state: 'reviewed', text: `Reviewed: ${plural(total, 'finding')}${total ? ` (${counts.critical} critical, ${counts.design} design, ${counts.minor} minor)` : ''} from ${plural(agent.leads, 'lead')}.${because}` };
  }
  if (agent.cache?.hit) return { state: 'cached', text: `Already reviewed at this commit. Earlier report: ${agent.cache.reports?.[0] ?? 'see the cache'}.` };
  if (why) return { state: 'missing', text: `⚠ Did not report: ${plural(agent.leads, 'lead')} and an always-review trigger (${why}), but no findings were saved. Treat this agent's area as not reviewed.` };
  if (agent.leads === 0) return { state: 'no-leads', text: 'No leads, so no model review. This is not a check that the code is sound.' };
  return { state: 'missing', text: `⚠ Did not report: ${plural(agent.leads, 'lead')} found, but no findings were saved. Treat this agent's area as not reviewed.` };
}

export function buildReport({ summary, findings, ticket, fileStatus = {} }, { now = new Date(), autoFixDiff = null } = {}) {
  const agents = summary.agents.map((agent) => {
    const state = agentState(agent, findings[agent.id]);
    // An agent with several tools applied the rules of each one, counted against the files that tool read: the first tool's
    // coverage is the agent's, and each later tool keeps its own under alsoTools (Test Tailor reads only test files).
    const coverageOf = (tool) => (tool === agent.tool ? agent.coverage : agent.alsoTools?.find((entry) => entry.tool === tool)?.coverage);
    const counts = (agent.tools ?? [agent.tool]).map((tool) => rulesApplied(tool, coverageOf(tool))).filter((count) => count !== undefined);
    const rules = counts.length ? counts.reduce((sum, count) => sum + count, 0) : undefined;
    // "N rules applied" goes on every result where files were read, so a short result is not mistaken for a thin check.
    return {
      id: agent.id, name: agent.name, tool: agent.tool, tools: agent.tools ?? [agent.tool], leads: agent.leads ?? 0,
      ...(agent.triggers?.count ? { triggers: agent.triggers.reasons } : {}),
      ...state,
      ...(rules ? { rulesApplied: rules, text: `${state.text} ${plural(rules, 'rule')} applied.` } : {}),
    };
  });
  const order = summary.agents.map((agent) => agent.id);
  // The origin label is display only: it never changes a finding's severity, and a value a model might add is dropped.
  const all = summary.agents.flatMap((agent) => (findings[agent.id]?.findings ?? []).map((entry) => {
    const { origin: _fromModel, ...finding } = entry;
    const origin = originOf(finding, fileStatus);
    return { ...finding, ...(origin ? { origin } : {}), agent: agent.id, agentName: agent.name };
  }));
  const byOrder = (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || order.indexOf(a.agent) - order.indexOf(b.agent) || a.id.localeCompare(b.id, undefined, { numeric: true });
  const decisions = all.filter((f) => f.disposition === 'needs-decision').sort(byOrder);
  const fixed = all.filter((f) => f.disposition === 'auto-fixed').sort(byOrder);
  const wouldFix = all.filter((f) => f.disposition === 'would-auto-fix').sort(byOrder);
  // Auto-fix is the one thing that can change the developer's files, so the report always says whether it was on and what was edited.
  const editedFiles = [...new Set(fixed.flatMap((f) => f.locations.map((place) => place.file)))];

  // One entry per distinct coverage line, naming the agents it applies to.
  const coverageByLine = new Map();
  for (const agent of summary.agents) {
    if (!agent.coverage?.line) continue;
    const line = agent.coverage.line.replace(/^Coverage: /, '');
    coverageByLine.set(line, [...(coverageByLine.get(line) ?? []), agent.name]);
  }
  const coverageLines = [...coverageByLine].map(([line, names]) => ({ agents: names, line }));
  const unchecked = new Map();
  for (const agent of summary.agents) for (const file of agent.coverage?.unchecked ?? []) unchecked.set(file.path, file.language);
  const incomplete = agents.filter((agent) => agent.state === 'missing');

  // SS-136: every file that was counted but not read as code is named with its reason, and the per-agent counts are stated
  // so a reader can see why one agent's number differs from another's.
  const named = (pick) => {
    const byPath = new Map();
    for (const agent of summary.agents) {
      for (const entry of pick(agent) ?? []) {
        const path = typeof entry === 'string' ? entry : entry.path;
        const known = byPath.get(path) ?? { path, reason: typeof entry === 'string' ? undefined : entry.reason, agents: [] };
        known.agents.push(agent.name);
        byPath.set(path, known);
      }
    }
    return [...byPath.values()];
  };
  const excludedFiles = named((agent) => agent.excludedFiles);
  const nonCodeFiles = named((agent) => agent.coverage?.nonCodeFiles).map((file) => ({ ...file, reason: 'data, docs or resources, not source code' }));
  const notReadFiles = named((agent) => agent.coverage?.notRead);
  const fileCounts = summary.agents.filter((agent) => agent.status !== 'empty').map((agent) => ({
    agent: agent.name, changed: agent.changedCount ?? 0, excluded: agent.excludedCount ?? 0, scanned: agent.scannedCount ?? 0,
  }));

  // Leads an agent looked at and set aside, kept so the reader can audit what was thrown away (the findings file already stores them).
  const dismissed = summary.agents.flatMap((agent) => (findings[agent.id]?.dismissed ?? []).map((entry) => ({ agent: agent.name, ...entry })));

  const counts = {
    needsDecision: decisions.length,
    critical: decisions.filter((f) => f.severity === 'critical').length,
    design: decisions.filter((f) => f.severity === 'design').length,
    minor: decisions.filter((f) => f.severity === 'minor').length,
    autoFixed: fixed.length,
    wouldAutoFix: wouldFix.length,
    uncheckedFiles: unchecked.size,
    agentsNotReported: incomplete.length,
  };

  let nextStep;
  const firstCritical = decisions.find((f) => f.severity === 'critical');
  if (firstCritical) nextStep = `Start with ${firstCritical.id}: ${firstCritical.title}.`;
  else if (decisions.length) nextStep = `Work through the ${plural(decisions.length, 'item')} that ${decisions.length === 1 ? 'needs' : 'need'} your decision, top to bottom.`;
  else if (incomplete.length || unchecked.size) nextStep = `No findings were reported, but ${incomplete.length ? `${incomplete.map((a) => a.name).join(' and ')} did not report` : `${plural(unchecked.size, 'file')} could not be checked`}. Look at Coverage before you rely on that.`;
  else nextStep = 'No findings from the agents that ran. See Coverage for what they could and could not read.';

  return {
    schemaVersion: REPORT_SCHEMA,
    generatedAt: now.toISOString(),
    branch: summary.branch, head: summary.head, base: summary.base,
    modelTokensInPass1: summary.modelTokens ?? 0,
    ticket: ticket ? { id: ticket.id, source: ticket.source, title: ticket.title } : null,
    // An id with no ticket file behind it was only guessed from the branch name, so nothing was checked against criteria.
    guessedTicket: !ticket && summary.ticket?.id ? summary.ticket.id : null,
    autoFix: { enabled: summary.settings?.autoFix === true || fixed.length > 0, files: editedFiles, diff: autoFixDiff?.text ?? null, diffTruncated: autoFixDiff?.truncated ?? false },
    agents, counts, decisions, fixed, wouldFix,
    coverage: {
      lines: coverageLines, unchecked: [...unchecked].map(([path, language]) => ({ path, language })),
      fileCounts, excluded: excludedFiles, nonCode: nonCodeFiles, notRead: notReadFiles,
    },
    dismissed,
    nextStep,
    closing: closingMessage({ counts, agents, coverage: { unchecked: [...unchecked] } }),
  };
}

function location(finding) {
  const first = finding.locations[0];
  if (!first) return '';
  const more = finding.locations.length > 1 ? ` (+${finding.locations.length - 1} more)` : '';
  return `\`${first.file}${first.line ? `:${first.line}` : ''}\`${more}`;
}

function itemCell(finding) {
  return cell([`**${finding.title}**`, location(finding), finding.rule ? `\`${finding.rule}\`` : '', finding.origin ?? ''].filter(Boolean).join(' · '));
}

function table(findings) {
  return ['| # | Severity | Item |', '| --- | --- | --- |', ...findings.map((f) => `| ${f.id} | ${tag(f.severity)} | ${itemCell(f)} |`)].join('\n');
}

function fenced(text, language = '') {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}${language}\n${text}\n${fence}`;
}

const DIFF_LINE_LIMIT = 300;

/** The edits auto-fix left in the working tree, from read-only `git diff`. Capped so a big edit cannot flood the report. */
export function diffOfEditedFiles(repo, files) {
  if (!files.length) return null;
  try {
    const text = execFileSync('git', ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', ...files], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
    const lines = text.split('\n');
    return lines.length > DIFF_LINE_LIMIT ? { text: lines.slice(0, DIFF_LINE_LIMIT).join('\n'), truncated: true } : { text, truncated: false };
  } catch {
    return null; // the report still lists the files; only the diff is missing
  }
}

function detail(finding) {
  const lines = [`### ${finding.id} ${SEVERITIES[finding.severity].icon} ${finding.title}`, ''];
  if (finding.voiceLine) lines.push(`> **${finding.agentName}:** ${finding.voiceLine}`, '');
  const facts = [location(finding), finding.rule ? `\`${finding.rule}\`` : '', finding.origin ?? '', finding.confidence ? `confidence ${finding.confidence}` : ''].filter(Boolean);
  if (facts.length) lines.push(facts.join(' · '), '');
  if (finding.flaggedText) lines.push(fenced(finding.flaggedText), '');
  if (finding.evidence) lines.push(`**Evidence:** ${finding.evidence}`, '');
  if (finding.verify) lines.push(`**Verify:** ${finding.verify}`, '');
  if (finding.recommendation) lines.push(`**Recommendation:** ${finding.recommendation}`, '');
  if (finding.fixNote) lines.push(`**Changed:** ${finding.fixNote}`, '');
  return lines.join('\n').trimEnd();
}

const listOf = (names) => (names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and '));

/**
 * SS-135: the last lines `swag-scan report` prints, so the run skill shows them as they are and adds nothing.
 * "Success" and "complete" are said only for a full run: at least one item, every agent that started reported, and no
 * file was left unchecked. Every other case says what was not reviewed and points to Coverage. It never says "clean".
 */
export function closingMessage({ counts, agents, coverage }) {
  const missing = agents.filter((entry) => entry.state === 'missing').map((entry) => entry.name);
  const unchecked = coverage.unchecked.length;
  const items = counts.needsDecision;
  const offer = `Would you like to validate the ${plural(items, 'item')} found?`;
  const gaps = [];
  if (missing.length) gaps.push(`${listOf(missing)} did not report, so ${missing.length === 1 ? 'that area was' : 'those areas were'} not reviewed`);
  if (unchecked) gaps.push(`${plural(unchecked, 'file')} could not be checked`);
  if (gaps.length) {
    return [
      `⚠️ Swag Scan finished, but this is not a full review: ${gaps.join(', and ')}.`,
      items ? 'See Coverage for what was not reviewed.' : 'No items were reported, which says nothing about the parts that were not reviewed. See Coverage.',
      ...(items ? [offer] : []),
    ].join('\n');
  }
  if (!items) {
    return ['Swag Scan finished, and no items were reported.', 'That does not mean the code has no problems: see Coverage for what was and was not read.'].join('\n');
  }
  return ['🎊 Success!', 'Swag Scan finished, and the report is complete ✅.', offer].join('\n');
}

export function renderMarkdown(report) {
  const out = [];
  const base = report.base ? `${report.base.ref}${report.base.autoDetected ? ' (auto-detected)' : ''}` : 'no base found';
  out.push(`# Swag Scan report: ${report.branch ?? 'detached HEAD'} vs ${base}`, '');
  out.push([report.head ? `commit \`${report.head.slice(0, 7)}\`` : '', report.ticket ? `ticket ${report.ticket.id}${report.ticket.title && !report.ticket.title.startsWith(report.ticket.id) ? ` (${report.ticket.title})` : report.ticket.title ? ` (${report.ticket.title.slice(report.ticket.id.length).replace(/^[:\s-]+/, '')})` : ''}` : `no ticket${report.guessedTicket ? ` (${report.guessedTicket} is only a guess from the branch name, and no ticket file was found)` : ''}`].filter(Boolean).join(' · '), '');

  const { counts } = report;
  out.push(counts.needsDecision
    ? `**${plural(counts.needsDecision, 'item')} ${counts.needsDecision === 1 ? 'needs' : 'need'} your decision** (${counts.critical} critical, ${counts.design} design, ${counts.minor} minor).${counts.autoFixed ? ` ${counts.autoFixed} fixed for you.` : ''}${counts.wouldAutoFix ? ` ${counts.wouldAutoFix} would have been fixed with auto-fix on.` : ''}`
    : `**Nothing needs your decision.**${counts.autoFixed ? ` ${counts.autoFixed} fixed for you.` : ''} This is not a statement that the code is clean: see Coverage.`, '');
  out.push(`**Next:** ${report.nextStep}`, '');
  out.push(report.autoFix.enabled
    ? `**Auto-fix: on.** The Inspector may edit files.${report.autoFix.files.length ? ` It edited ${plural(report.autoFix.files.length, 'file')}: ${report.autoFix.files.map((file) => `\`${file}\``).join(', ')}. The diff is under "Done for you".` : ' It recorded no edits.'}`
    : '**Auto-fix: off.** The Inspector did not edit any files.', '');

  out.push('## Needs your decision', '');
  out.push(report.decisions.length ? table(report.decisions) : 'None reported.', '');

  if (report.fixed.length) {
    out.push('## Done for you', '', table(report.fixed), '');
    out.push('**What changed in your files** (edits the Inspector recorded; run `git status` to see everything in your working tree):', '');
    if (report.autoFix.diff) {
      out.push(fenced(report.autoFix.diff, 'diff'), '');
      if (report.autoFix.diffTruncated) out.push(`The diff is cut off after ${DIFF_LINE_LIMIT} lines. Run \`git diff\` for the rest.`, '');
    } else {
      out.push('No uncommitted change was found in those files (already committed, or untracked), so there is no diff to show. Check `git diff` and `git log`.', '');
    }
  }
  if (report.wouldFix.length) out.push('## Would have been fixed (auto-fix was off)', '', 'Low-risk items with a safe fix. Nothing was changed.', '', table(report.wouldFix), '');

  out.push('## Who looked at what', '', '| Agent | Result |', '| --- | --- |', ...report.agents.map((agent) => `| ${agent.name} | ${cell(agent.text)} |`), '');

  out.push('## Coverage', '');
  const sameForAll = report.coverage.lines.length === 1;
  out.push(...(report.coverage.lines.length
    ? report.coverage.lines.map(({ agents, line }) => `- ${sameForAll ? '' : `${agents.join(', ')}: `}${line}`)
    : ['- No coverage information.']));
  if (report.coverage.unchecked.length) {
    out.push('', '⚪ **Unchecked** (no verdict either way):', ...report.coverage.unchecked.map((file) => `- \`${file.path}\` (${file.language})`));
  }
  const counted = report.coverage.fileCounts ?? [];
  if (counted.length) {
    const same = counted.every((entry) => entry.changed === counted[0].changed && entry.excluded === counted[0].excluded && entry.scanned === counted[0].scanned);
    out.push('', same
      ? `**Files:** ${counted[0].changed} changed, ${counted[0].excluded} excluded, ${counted[0].scanned} scanned (the same for every agent).`
      : `**Files:** ${counted.map((entry) => `${entry.agent}: ${entry.changed} changed, ${entry.excluded} excluded, ${entry.scanned} scanned`).join('; ')}.`);
  }
  const listFiles = (title, files) => files?.length && out.push('', title, ...files.map((file) => `- \`${file.path}\`${file.reason ? `: ${file.reason}` : ''}${file.agents?.length && file.agents.length < counted.length ? ` (${file.agents.join(', ')})` : ''}`));
  listFiles('**Excluded** (counted as changed, never read):', report.coverage.excluded);
  listFiles('**Not code** (read as data, so no code verdict):', report.coverage.nonCode);
  listFiles('**Not read by every agent:**', report.coverage.notRead);
  out.push('');

  if (report.dismissed?.length) {
    out.push('## Dismissed leads', '', `${plural(report.dismissed.length, 'lead')} looked at and set aside, so you can check the call:`, '');
    for (const entry of report.dismissed.slice(0, DISMISSED_LIMIT)) {
      const place = entry.file ? `\`${entry.file}${entry.line ? `:${entry.line}` : ''}\`` : 'no location';
      out.push(`- ${place}${entry.rule ? ` \`${entry.rule}\`` : ''} (${entry.agent}): ${cell(entry.reason)}`);
    }
    if (report.dismissed.length > DISMISSED_LIMIT) out.push(`- ...and ${report.dismissed.length - DISMISSED_LIMIT} more in report.json.`);
    out.push('');
  }

  const detailed = [...report.decisions, ...report.fixed, ...report.wouldFix];
  if (detailed.length) out.push('## Details', '', detailed.map(detail).join('\n\n'), '');
  return `${out.join('\n').trimEnd()}\n`;
}

/**
 * Writes report.md, report.html and report.json to the run folder, keeps a copy in .swag-scan/reports/<commit>/ that survives the next
 * scan, and records each reviewed agent in the result cache so an identical re-run is recognised.
 */
export function writeReport({ runDir, repo, now = new Date() }) {
  const run = loadRun(runDir);
  const fixedFiles = [...new Set(Object.values(run.findings).flatMap((entry) => (entry?.findings ?? []).filter((f) => f.disposition === 'auto-fixed').flatMap((f) => (f.locations ?? (f.file ? [{ file: f.file }] : [])).map((place) => place.file))))];
  const report = buildReport(run, { now, autoFixDiff: diffOfEditedFiles(repo, fixedFiles) });
  const markdown = renderMarkdown(report);

  const keepDir = join(repo, '.swag-scan', 'reports', (run.summary.head ?? 'unknown').slice(0, 7));
  mkdirSync(keepDir, { recursive: true });
  const files = { markdown: join(runDir, 'report.md'), html: join(runDir, 'report.html'), json: join(runDir, 'report.json') };
  writeFileSync(files.markdown, markdown);
  writeFileSync(files.html, renderReportHtml(markdown)); // the page the dashboard opens: tables and bold text, not raw Markdown
  writeFileSync(files.json, `${JSON.stringify(report, null, 2)}\n`);

  const kept = { markdown: join(keepDir, 'report.md'), html: join(keepDir, 'report.html'), json: join(keepDir, 'report.json') };
  copyFileSync(files.markdown, kept.markdown);
  copyFileSync(files.html, kept.html);
  copyFileSync(files.json, kept.json);
  const cached = [];
  for (const agent of run.summary.agents) {
    const findingsPath = join(runDir, `findings-${agent.id}.json`);
    if (!existsSync(findingsPath)) continue;
    const keptFindings = join(keepDir, `findings-${agent.id}.json`);
    copyFileSync(findingsPath, keptFindings);
    // An agent that edited files is not cached: its stored report describes edits that may be undone by the next run.
    if (agent.cache?.cacheable && agent.cache.key && !report.fixed.some((finding) => finding.agent === agent.id)) {
      const state = report.agents.find((entry) => entry.id === agent.id);
      storeCache({ tool: agent.tool, key: agent.cache.key, reports: [kept.markdown, keptFindings], summary: `${agent.name}: ${state.text}`, repo, now });
      cached.push(agent.id);
    }
  }
  emit(runDir, { kind: 'run-done', phase: 'report', count: report.counts.needsDecision });
  return { report, markdown, files, kept, cached };
}
