// Plain-language explanations for a failed file write (SS-127). A raw "ENOTDIR: not a directory, open ..." tells a person
// nothing about what to do. Each explanation says what was being saved, why it failed in a few words, and one next step.
// Nothing here touches the network or the file system.

const SANDBOX_HINT = 'If Claude Code\'s sandbox is on, it only lets commands write inside your project and the temp folder.';

/** The short reason for a Node file-system error code, or the error's own message when the code is not one we know. */
function reasonFor(error) {
  switch (error?.code) {
    case 'EACCES':
    case 'EPERM': return 'the system did not allow the write';
    case 'EROFS': return 'that location is read-only';
    case 'ENOTDIR': return 'part of that path is a file where a folder was expected';
    case 'EISDIR': return 'a folder is in the way of a file';
    case 'ENOSPC': return 'the disk is full';
    case 'EEXIST': return 'something with that name already exists';
    default: return String(error?.message ?? error).replace(/^Error: /, '');
  }
}

/** True when the error looks like a file write that could not happen, as opposed to a bug in Swag Scan. */
export function isWriteFailure(error) {
  return ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EISDIR', 'ENOSPC', 'EEXIST'].includes(error?.code);
}

/** Saving the settings file (/swag-scan:config, `swag-scan config set`). Says how to get around a sandbox that blocks it. */
export function settingsWriteMessage(error, path) {
  const blocked = ['EACCES', 'EPERM', 'EROFS'].includes(error?.code);
  const next = blocked
    ? `${SANDBOX_HINT} Either allow writes to ${path.replace(/[\\/][^\\/]+$/, '')} (the sandbox.filesystem.allowWrite setting), or set SWAG_SCAN_SETTINGS to a file inside your project.`
    : 'Check that path, or set SWAG_SCAN_SETTINGS to a file inside your project.';
  return `Swag Scan could not save your settings to ${path} (${reasonFor(error)}). Nothing was changed. ${next} `
    + 'Scans do not need saved settings: `/swag-scan:run` uses the defaults.';
}

/** Writing the report or the live view into <repo>/.swag-scan/. `what` is "the report" or "the live view page". */
export function scanWriteMessage(error, what, folder) {
  const blocked = ['EACCES', 'EPERM', 'EROFS'].includes(error?.code);
  const next = blocked
    ? 'Next step: make sure Claude Code is allowed to write inside this repository, then run the command again.'
    : `Next step: look at ${folder} (a file named .swag-scan, or a leftover file in that folder, can be in the way), delete what should not be there, then run the command again.`;
  return `Swag Scan could not finish: it could not write ${what} under ${folder} (${reasonFor(error)}). ${next}`;
}
