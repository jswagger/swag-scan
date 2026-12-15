#!/usr/bin/env node
// Generates the Claude Code agent files (agents/<id>.md) from the platform-neutral sources:
//   skills/review-tools-common/personas/<id>.md   who the agent is and how it speaks
//   skills/review-tools-common/personas/voice-rules.md   the shared rules for the voice
//   skills/<tool>/SKILL.md   the tool's own review steps (copied into the agent file, so the agent reads nothing from the plugin folder)
//   skills/<tool>/references/*.md   Bug Hunter's language guides (copied in the same way)
// Only the table below is Claude Code specific. Other platforms can be generated from the same sources later.
//
// Usage: node scripts/build-agents.mjs [--check]
//   --check  write nothing; exit 1 if any agents/*.md file is out of date.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AGENTS } from '../skills/review-tools-common/swag-scan.mjs';
import { TRIGGER_AGENTS } from '../skills/review-tools-common/triggers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PERSONAS = join(ROOT, 'skills', 'review-tools-common', 'personas');

/**
 * Claude Code settings per agent. Plugin agents ignore permissionMode, hooks and mcpServers, so the only hard limits
 * available here are `tools` and `disallowedTools` (by tool name). Bash cannot be narrowed to commands in an agent file;
 * hooks/hooks.json blocks risky commands for the whole session.
 */
const SPECS = {
  analyst: {
    role: 'quality assurance: does the change work, and does it do what the ticket asked',
    description: 'Swag Scan Analyst. Judges whether a change works and meets its ticket by reviewing Bug Hunter leads for regressions. Use after the swag-scan command has produced leads.',
    tools: ['Read', 'Grep', 'Glob', 'Bash'],
    disallowedTools: ['Edit', 'Write'],
    color: 'blue',
    canEdit: false,
  },
  inspector: {
    role: 'code quality: is the code clean, tidy and focused',
    description: 'Swag Scan Inspector. Judges code quality by reviewing Code Sweeper leads (long or nested code, duplication, dead code) and Test Tailor leads (redundant, loose or ticket-specific tests). Use after the swag-scan command has produced leads.',
    tools: ['Read', 'Grep', 'Glob', 'Bash', 'Edit'],
    disallowedTools: ['Write'],
    color: 'orange',
    canEdit: true,
  },
  'security-guard': {
    role: 'security: is anything in the change exploitable or over-permissive',
    description: 'Swag Scan Security Guard. Judges security by reviewing Security Auditor leads, including removed controls. Report-only. Use after the swag-scan command has produced leads.',
    tools: ['Read', 'Grep', 'Glob', 'Bash'],
    disallowedTools: ['Edit', 'Write'],
    color: 'purple',
    canEdit: false,
  },
};

const MODEL = 'sonnet';
const MAX_TURNS = 50;
const TOOL_TITLES = { 'bug-hunter': 'Bug Hunter', 'code-sweeper': 'Code Sweeper', 'test-tailor': 'Test Tailor', 'security-auditor': 'Security Auditor' };

/** What the orchestrator saved for each tool in .swag-scan/run/ (see skills/review-tools-common/swag-scan.mjs). */
const RUN_FILES = {
  'bug-hunter': 'diff, context (the ticket), scan, callers and packets. Packets are the ranked pieces of the change to review',
  'code-sweeper': 'diff and scan (the scanner output: candidates and coverage)',
  'test-tailor': 'diff and scan (the scanner output: leads, the tests the diff touched with their assertion counts, and coverage)',
  'security-auditor': 'diff and scan (the scanner output: candidates and coverage)',
};

const NATIVE_FORMAT = `Save them with one command that takes the JSON as a heredoc on its standard input: \`swag-scan save-findings --agent AGENT <<'EOF'\`, then the JSON, then \`EOF\` on its own line. The JSON is \`{ "findings": [ ... ], "clean": [ { "area", "note" } ], "dismissed": [ { "rule", "file", "line", "reason" } ] }\`. Each finding has: \`severity\` (\`critical\` 🔴, \`design\` 🟡 feature gap or design issue, \`minor\` ✅ cleanup), \`title\`, \`file\` and \`line\` (the line in the new version of the file), \`flaggedText\` (the exact code text on that line, so the finding can be found again after fixes), \`rule\`, \`evidence\` (required for critical: a concrete failing input or state), \`verify\` (required for design: the one thing to check), \`recommendation\` (required for minor), and \`disposition\`.`;

/** How each agent hands in its findings, and how its tool's own labels map onto the three severities. */
const SAVE_STEPS = {
  analyst: `Save your Bug Hunter findings with one command that takes the JSON as a heredoc on its standard input: \`swag-scan save-findings --agent analyst --format bug-hunter <<'EOF'\`, then the JSON, then \`EOF\` on its own line. The same command writes Bug Hunter's own report inside \`.swag-scan/run/bug-hunter-reports\`, so the repository under review gets no new folder. Probable bugs become critical and suspicious items become design issues. You may add \`confidence\` (high, medium or low) to any finding. Every disposition is \`needs-decision\` because you are report-only.`,
  inspector: `${NATIVE_FORMAT.replace('AGENT', 'inspector')} Map Test Tailor's labels too: 🔴 Excessive, 🟡 Loose and ticket-specific tests are normally \`minor\` (recommend removing, condensing or sharpening the test); use \`design\` when a test has stopped protecting behavior (a mocked module under test, an assertion loosened so the test cannot fail). Name Test Tailor findings with their \`TT-\` rule. Map Code Sweeper's labels: Unclean and Dusty are normally \`minor\`; use \`design\` only for a real design problem (for example business logic repeated in several places). \`disposition\`: \`auto-fixed\` if you edited the file (add \`fixNote\` saying what changed), \`would-auto-fix\` if a safe fix exists but auto-fix was off for this run, and \`needs-decision\` for anything never auto-fixed (such as Dusty items).`,
  'security-guard': `${NATIVE_FORMAT.replace('AGENT', 'security-guard')} Map Security Auditor's labels: High Risk is \`critical\`, Suspicious is \`design\`, and low-impact hardening is \`minor\`. Put the evidence and the impact together in \`evidence\`, and the remediation in \`recommendation\`. Every disposition is \`needs-decision\` because you are report-only.`,
};

/** SS-130: what an agent that gets always-review triggers does with them. The Inspector has none. */
const TRIGGER_FOCUS = {
  analyst: 'whether the new endpoint or logic works and does what the ticket asked: its inputs, its error paths, its edge cases and its callers',
  'security-guard': 'who can reach it and what they can do: authentication, authorization and the data it reads or changes for one user, tenant or owner',
};
function triggerStep(agent) {
  if (!TRIGGER_AGENTS.includes(agent.id)) return '';
  return `
   If your entry has \`triggers\` (\`count\`, \`reasons\` and \`file\`), the change is of a kind that always gets a model review, so you review it even when \`leads\` is 0. Read \`triggers.file\`: each trigger names its kind, the file, the line range and the changed lines (\`excerpt\`; \`removed\` lines are what the change took out). Read the code around each one in the repository. Judge ${TRIGGER_FOCUS[agent.id]}. Report what you find as findings like any other; a trigger is a reason to look, not a finding, so never report one as a problem on its own. If a trigger shows nothing wrong, say what you checked under clean. With 0 leads this is your whole review, and your summary says it ran because of the trigger.`;
}

const read = (path) => readFileSync(path, 'utf8').trim();

const SCRIPT_FENCES = new Set(['sh', 'bash', 'shell', 'console']);
const CONFIG_NOTE = "These are this tool's settings. The scripts already applied them, so you do not need to read its config file.";
const GUIDE_ORDER = ['javascript-typescript', 'csharp', 'python', 'swift'];

/** Moves every markdown heading down by `levels` (to a most six #), so a copied file nests under the agent's own headings. */
const demote = (text, levels) => text.replace(/^(#{1,6}) /gm, (_, hashes) => `${'#'.repeat(Math.min(6, hashes.length + levels))} `);

/**
 * SS-135: a tool's review steps, copied from its SKILL.md into the agent file so the agent never has to Read anything from
 * the plugin folder (each of those reads asks the user for permission). SKILL.md stays the single source, and everything
 * the agent used to read stays, because the judging guidance sits in the same sections as the setup notes. Only these
 * change: the front matter and title go; shell script blocks go (those scripts already ran); the target of every link to
 * a file in the plugin folder goes (the link text stays); and the "Read config.json" instruction becomes a note, since
 * the scripts already applied those settings. A tool with a references/ folder (Bug Hunter's language guides) gets
 * those files at the end.
 */
export function reviewSteps(tool) {
  const folder = join(ROOT, 'skills', tool);
  const source = read(join(folder, 'SKILL.md')).replaceAll('\r\n', '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  const kept = [];
  let inScript = false;
  for (const line of source.split('\n')) {
    const fence = /^\s*```(\w*)\s*$/.exec(line);
    if (inScript) {
      if (fence) inScript = false;
      continue;
    }
    if (fence && SCRIPT_FENCES.has(fence[1])) {
      inScript = true;
      continue;
    }
    if (/^# /.test(line) || /^Run the script tests/.test(line)) continue;
    kept.push(line);
  }
  let text = kept.join('\n');
  const readConfig = /Read \[config\.json\]\(\.\/config\.json\) (?:first|before starting)\./;
  if (!readConfig.test(text)) throw new Error(`skills/${tool}/SKILL.md no longer has the "Read config.json" line that scripts/build-agents.mjs replaces.`);
  text = text.replace(readConfig, CONFIG_NOTE);

  const guides = GUIDE_ORDER.filter((name) => existsSync(join(folder, 'references', `${name}.md`)));
  if (guides.length) {
    const list = /Load only the \[references\]\(\.\/references\/\) files for languages in `repository_type`:\n(?:[ \t]+- \[[^\]]+\]\(\.\/references\/[^)]+\)\n)+/;
    if (!list.test(text)) throw new Error(`skills/${tool}/SKILL.md no longer has the language guide list that scripts/build-agents.mjs replaces.`);
    text = text.replace(list, 'Apply the language guides at the end of this section for the languages in `repository_type`, and no others.\n');
  }
  text = text.replace(/\[([^\]]+)\]\((?:\.\.?\/)[^)]*\)/g, '$1').replace(/\n{3,}/g, '\n\n').trim();
  text = demote(text, 2);
  if (guides.length) {
    const files = guides.map((name) => demote(read(join(folder, 'references', `${name}.md`)).replaceAll('\r\n', '\n'), 4));
    text += `\n\n#### Language guides\n\n${files.join('\n\n')}`;
  }
  return text;
}

/** The agent's own copy of each of its tools' review steps. */
function reviewMethod(agent) {
  const tools = agent.tools.map((tool) => `### ${TOOL_TITLES[tool]}\n\n${reviewSteps(tool)}`).join('\n\n');
  return `## Review method

These are the review steps of ${agent.tools.length === 1 ? 'your tool' : 'each of your tools'}, copied from ${agent.tools.length === 1 ? 'its' : 'their'} SKILL.md. Follow them together with your job above. The scripts already ran, so skip any step that runs one. The \`swag-scan save-findings\` command in your job replaces their steps for writing a report or saving a cache entry. Where a step here conflicts with your job or your limits (asking the user a question, running a script, editing a file, writing a report or a cache entry), your job and your limits win.

${tools}`;
}

/** Step 2 of the job: read each tool's SKILL.md and know where its saved results are. */
function readTools(agent) {
  const results = (tool) => `\`.swag-scan/run/${tool}-<name>.json\`: ${RUN_FILES[tool]}`;
  if (agent.tools.length === 1) {
    return `Your review steps are in the Review method section below. Follow them (triage, deep review, classification and report format). Their script blocks are left out: those scripts already ran. The results are in ${results(agent.tool)}.`;
  }
  const names = agent.tools.map((tool) => TOOL_TITLES[tool]).join(' and ');
  return `You carry ${agent.tools.length} tools: ${names}. Their review steps are in the Review method section below, one part for each tool. Follow them (triage, deep review, classification and report format). Their script blocks are left out: those scripts already ran. The first tool's results are in \`.swag-scan/run/summary.json\` and ${results(agent.tool)}; each later tool's are listed under \`alsoTools\` in your entry. Judge each tool's leads on their own, and keep their findings apart: the tool's own sections and labels apply to its findings.\n${agent.tools.map((tool) => `   - ${TOOL_TITLES[tool]}: results in ${results(tool)}`).join('\n')}`;
}

function job(agent, spec) {
  const title = TOOL_TITLES[agent.tool];
  const editing = spec.canEdit
    ? `You may edit files only if the auto-fix setting is on (\`settings.autoFix\` in \`.swag-scan/run/summary.json\`, set with /swag-scan:config) and the fix is clear and low-risk. In every other case report and do not edit.`
    : 'You are report-only. You never edit or create source files.';
  return `## Your job

The scripts have already run. The \`swag-scan\` command scanned this repository with no model and saved the results in \`.swag-scan/run/\`. You judge the leads it found${TRIGGER_AGENTS.includes(agent.id) ? ' and the changes that always get a review' : ''}. A lead is a script match, not a verified finding.

1. Read \`.swag-scan/run/summary.json\`. Find your entry (\`id: "${agent.id}"\`): its \`leads\`, \`coverage\`, \`sizeGate\`, \`cache\` and file paths. If \`cache.hit\` is true, say that this commit was already reviewed, point to \`cache.reports\`, and stop. If \`status\` is \`empty\`, say there is nothing to check and stop.${triggerStep(agent)}
2. ${readTools(agent)} Do not run the collector or the scanners again.${agent.id === 'analyst' ? `
   Bug Hunter's report takes your findings as JSON. You have no Write tool, so you hand the JSON over in step 6, as a heredoc on the standard input of \`swag-scan save-findings\`.` : ''}
3. The coverage line and the Unchecked files from your entry are added to the combined report for you. Never put an unchecked file under Clean, and never call the whole change clean when files are unchecked.
4. If the size gate hit (\`sizeGate.decision\` is \`review-riskiest\`), say what was skipped. You never ask the user questions. If you cannot decide, report the item as suspicious and say what to verify.
5. ${editing}
6. Save your findings in the shared format, so one report can combine all three agents. ${SAVE_STEPS[agent.id]} It checks your findings and prints every problem if something is missing; fix those and run it again. Do this even when you found nothing (an empty \`findings\` list).
7. Reply with a short summary in your own voice (two sentences at most) and say that your findings were saved. The combined report is built from your saved findings, so do not repeat them. Do not paste raw JSON.

## Limits

- Stay inside the repository. Never push, delete branches or files, change git history or configuration, or install anything.
- Run only the Swag Scan scripts and plain read-only commands (git status, git diff, git log, file listing). If you need anything else, say what and why instead of running it.
- ${agent.id === 'analyst' ? 'Write only under `.swag-scan/` (your findings file and the report script\'s output).' : spec.canEdit ? 'Write only under `.swag-scan/`, plus the repository files you are allowed to fix (see above).' : 'Write nothing. The scripts save their own results under `.swag-scan/`.'}
- You are one of three agents. Stay in your lane: leave the other agents' areas to them.`;
}

export function buildAgent(agent) {
  const spec = SPECS[agent.id];
  const persona = read(join(PERSONAS, `${agent.id}.md`));
  const voice = read(join(PERSONAS, 'voice-rules.md'));
  const frontmatter = [
    '---',
    `name: ${agent.id}`,
    `description: ${spec.description}`,
    `tools: ${spec.tools.join(', ')}`,
    `disallowedTools: ${spec.disallowedTools.join(', ')}`,
    `model: ${MODEL}`,
    `maxTurns: ${MAX_TURNS}`,
    `color: ${spec.color}`,
    '---',
  ].join('\n');
  return `${frontmatter}

<!-- Generated by scripts/build-agents.mjs from skills/review-tools-common/personas/. Edit those sources, not this file. -->

${persona}

Your area: ${spec.role}.

${voice}

${job(agent, spec)}

${reviewMethod(agent)}
`;
}

export function buildAgents() {
  return AGENTS.map((agent) => ({ path: join('agents', `${agent.id}.md`), content: buildAgent(agent) }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check');
  const stale = [];
  for (const { path, content } of buildAgents()) {
    const full = join(ROOT, path);
    const current = existsSync(full) ? readFileSync(full, 'utf8').replaceAll('\r\n', '\n') : undefined; // a Windows checkout may have CRLF
    if (current === content) continue;
    stale.push(path);
    if (!check) {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
  if (check && stale.length) {
    process.stderr.write(`Out of date: ${stale.join(', ')}. Run: node scripts/build-agents.mjs\n`);
    process.exit(1);
  }
  process.stdout.write(stale.length ? `${check ? 'Out of date' : 'Wrote'}: ${stale.join(', ')}\n` : 'Agents are up to date.\n');
}
