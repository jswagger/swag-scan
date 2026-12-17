// Leads for what a deleted (or moved-away) file leaves behind: imports, paths and config entries that still name it.
// Matching is by name, so every hit is a lead the reviewer confirms, never proof. Indirect references (a config key such as
// `paths.proxySetup`, a dynamic import built from a variable) are not found.

import { execFileSync } from 'node:child_process';
import { createFileFilters } from '../../../review-tools-common/file-filters.mjs';

export const DELETED_FILE_RULE = 'DELETED_FILE_REFERENCE';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const extensionOf = (path) => path.slice(path.lastIndexOf('/') + 1).split('.').slice(1).pop()?.toLowerCase() ?? '';
const withoutExtension = (path) => path.replace(/\.[^./]+$/, '');
const baseNameOf = (path) => withoutExtension(path).slice(withoutExtension(path).lastIndexOf('/') + 1);

/**
 * Real search, the same `git grep` form as find-callers: tracked and untracked (non-ignored) files, whole word, fixed
 * string. Returns [{ file, line, text }]; no match is an empty list.
 */
export function gitGrepAll(term) {
  let output;
  try {
    output = execFileSync('git', ['grep', '-n', '-w', '-F', '--untracked', '-e', term, '--', '.'], {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
  return output.split('\n').filter(Boolean).map((row) => {
    const match = row.match(/^(.*?):(\d+):(.*)$/);
    return match ? { file: match[1], line: Number(match[2]), text: match[3] } : undefined;
  }).filter(Boolean);
}

/** A generic name such as `index` only counts when it looks like a path: `./index`, `/index`, `'src/index'`, `"index.ts"`. */
function looksLikePath(text, name) {
  const escaped = escapeRegex(name);
  return new RegExp(String.raw`(?:\.{1,2}/|/)${escaped}(?![\w-])|['"\`][^'"\`]*[/\\]${escaped}(?:\.\w+)?['"\`]|['"\`]${escaped}\.\w+['"\`]`).test(text);
}

/** What to search for: the full path, the path without its extension, and the base name (not for a move that kept its name). */
function searchTerms(entry) {
  const base = baseNameOf(entry.path);
  const terms = [{ term: entry.path, kind: 'path' }];
  const noExtension = withoutExtension(entry.path);
  if (noExtension !== entry.path && noExtension.includes('/')) terms.push({ term: noExtension, kind: 'path' });
  const movedKeepingName = entry.status === 'renamed' && entry.renamedTo && baseNameOf(entry.renamedTo) === base;
  // A file moved to another folder keeps its base name, and every import of the new location would match it, so only
  // its old path is searched.
  if (!movedKeepingName) terms.push({ term: base, kind: 'name' });
  return terms;
}

const describe = (entry) => (entry.status === 'renamed' ? `moved to \`${entry.renamedTo}\`` : 'deleted');

/**
 * @param {{ path: string, status: 'deleted' | 'renamed', renamedTo?: string }[]} removedFiles  From the collector.
 * @param {object} config  Bug Hunter config (`deletedFiles` and `scan.testFiles`).
 * @param {{ search?: (term: string) => { file: string, line: number, text: string }[] }} [options]
 * @returns {{ checked: number, referenced: number, notChecked: number, findings: object[] }}
 */
export function findDeletedFileReferences(removedFiles, config, { search = gitGrepAll } = {}) {
  const settings = config.deletedFiles ?? {};
  const extensions = new Set((settings.extensions ?? []).map((extension) => extension.toLowerCase()));
  const generic = new Set((settings.genericNames ?? []).map((name) => name.toLowerCase()));
  const maxLeads = settings.maxLeadsPerFile ?? 10;
  const ignoredFile = createFileFilters({ exclude: settings.ignoreFiles ?? [] }).isExcluded;
  const ignoredHit = createFileFilters({ exclude: settings.ignoreReferencesIn ?? [] }).isExcluded;
  const { isTestFile } = createFileFilters(config.scan);

  const removedPaths = new Set((removedFiles ?? []).map((entry) => entry.path));
  const movedTo = new Set((removedFiles ?? []).map((entry) => entry.renamedTo).filter(Boolean));
  const eligible = (removedFiles ?? []).filter((entry) => extensions.has(extensionOf(entry.path)) && !ignoredFile(entry.path));

  const findings = [];
  let checked = 0;
  let referenced = 0;
  let notChecked = 0;

  for (const entry of eligible) {
    const base = baseNameOf(entry.path);
    const hits = new Map();
    try {
      for (const { term, kind } of searchTerms(entry)) {
        for (const hit of search(term)) {
          // Not a reference left behind: a file that was also deleted, the moved file itself, or noise such as lock files.
          if (removedPaths.has(hit.file) || movedTo.has(hit.file) || ignoredHit(hit.file)) continue;
          if (kind === 'name' && generic.has(base.toLowerCase()) && !looksLikePath(hit.text, base)) continue;
          const key = `${hit.file}:${hit.line}`;
          if (!hits.has(key)) hits.set(key, { ...hit, matched: term });
        }
      }
    } catch {
      notChecked += 1; // git could not search: say so in the coverage line instead of reporting "none found"
      continue;
    }
    checked += 1;
    if (hits.size === 0) continue;
    referenced += 1;

    // Production code first: that is where a broken reference reaches users.
    const ordered = [...hits.values()].sort((a, b) => Number(isTestFile(a.file)) - Number(isTestFile(b.file)) || a.file.localeCompare(b.file) || a.line - b.line);
    const kept = ordered.slice(0, maxLeads);
    const omitted = ordered.length - kept.length;
    kept.forEach((hit, index) => {
      const isLast = index === kept.length - 1;
      findings.push({
        file: hit.file,
        rule: DELETED_FILE_RULE,
        severity: 'MEDIUM',
        confidence: 'low',
        line: hit.line,
        side: 'current',
        deletedFile: entry.path,
        deletedStatus: entry.status,
        ...(entry.renamedTo ? { renamedTo: entry.renamedTo } : {}),
        matched: hit.matched,
        snippet: hit.text.trim().slice(0, 200),
        ...(omitted ? { omittedReferences: omitted } : {}),
        message: `Still refers to \`${entry.path}\`, which this branch ${describe(entry)} (matched \`${hit.matched}\`). Check whether this is a live import, path or config entry that now breaks.`
          + (omitted && isLast ? ` ${omitted} more ${omitted === 1 ? 'reference' : 'references'} to this file ${omitted === 1 ? 'was' : 'were'} left out.` : ''),
      });
    });
  }
  return { checked, referenced, notChecked, findings };
}
