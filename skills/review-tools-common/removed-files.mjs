// Which files a branch removed or moved away, read from `git diff --name-status -z -M`.
// The collector's `files` list cannot say this: a file renamed with no edits has no hunks at all, and a renamed file with
// edits is listed only under its new path, so the old path would be lost. Bug Hunter uses this list to look for
// references to a file that is no longer there.

/**
 * @param {string} output  NUL-separated `git diff --name-status -z -M` output.
 * @returns {{ path: string, status: 'deleted' | 'renamed', renamedTo?: string }[]}
 */
export function parseRemovedFiles(output) {
  const parts = output.split('\0');
  const removed = [];
  for (let index = 0; index < parts.length; index += 1) {
    const code = parts[index];
    if (!code) continue;
    // R and C carry two paths (old, new); every other status carries one.
    if (code[0] === 'R') {
      removed.push({ path: parts[index + 1], status: 'renamed', renamedTo: parts[index + 2] });
      index += 2;
    } else if (code[0] === 'C') {
      index += 2; // a copy leaves its source in place
    } else {
      if (code[0] === 'D') removed.push({ path: parts[index + 1], status: 'deleted' });
      index += 1;
    }
  }
  return removed.filter((entry) => entry.path);
}
