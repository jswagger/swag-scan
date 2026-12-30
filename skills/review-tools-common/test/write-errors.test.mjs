import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { SettingsError, saveSettings } from '../settings.mjs';
import { isWriteFailure, scanWriteMessage, settingsWriteMessage } from '../write-errors.mjs';

const CLI = fileURLToPath(new URL('../swag-scan.mjs', import.meta.url));
const scratch = (context, prefix) => {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

test('isWriteFailure recognises file write failures and nothing else', () => {
  for (const code of ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EISDIR', 'ENOSPC', 'EEXIST']) assert.equal(isWriteFailure({ code }), true, code);
  assert.equal(isWriteFailure({ code: 'ENOENT' }), false);
  assert.equal(isWriteFailure(new Error('boom')), false);
  assert.equal(isWriteFailure(undefined), false);
});

test('the settings message names the path, the reason and both ways out of a blocked sandbox', () => {
  const message = settingsWriteMessage({ code: 'EPERM' }, '/home/me/.swag-scan/settings.json');
  assert.match(message, /could not save your settings to \/home\/me\/\.swag-scan\/settings\.json/);
  assert.match(message, /did not allow the write/);
  assert.match(message, /sandbox\.filesystem\.allowWrite/);
  assert.match(message, /SWAG_SCAN_SETTINGS/);
  assert.match(message, /Nothing was changed/);
  assert.match(message, /\/swag-scan:run` uses the defaults/);
});

test('a settings write that is not a permission problem does not blame the sandbox', () => {
  const message = settingsWriteMessage({ code: 'ENOTDIR' }, '/x/.swag-scan/settings.json');
  assert.match(message, /file where a folder was expected/);
  assert.doesNotMatch(message, /sandbox/);
});

test('the scan message says what could not be written, where, and one next step', () => {
  const blocked = scanWriteMessage({ code: 'EACCES' }, 'the report', '/repo/.swag-scan');
  assert.match(blocked, /^Swag Scan could not finish: it could not write the report under \/repo\/\.swag-scan/);
  assert.match(blocked, /allowed to write inside this repository/);
  const clash = scanWriteMessage({ code: 'EISDIR' }, 'the live view page', '/repo/.swag-scan');
  assert.match(clash, /folder is in the way of a file/);
  assert.match(clash, /Next step: look at \/repo\/\.swag-scan/);
  assert.doesNotMatch(`${blocked}${clash}`, /ENOTDIR|EISDIR|EACCES/);
});

test('saveSettings turns a blocked write into a SettingsError with a next step, and changes nothing', (context) => {
  const directory = scratch(context, 'swag-write-');
  const blocker = join(directory, 'blocker');
  writeFileSync(blocker, 'a file where the settings folder should be');
  const env = { SWAG_SCAN_SETTINGS: join(blocker, 'settings.json') };
  assert.throws(() => saveSettings({ autoFix: 'true' }, env, directory), (error) => {
    assert.ok(error instanceof SettingsError);
    assert.match(error.message, /could not save your settings/);
    assert.match(error.message, /SWAG_SCAN_SETTINGS/);
    assert.doesNotMatch(error.message, /ENOTDIR:/);
    return true;
  });
});

test('`swag-scan config set` prints the plain message and exits 1 when the settings file cannot be written', (context) => {
  const directory = scratch(context, 'swag-write-cli-');
  const blocker = join(directory, 'blocker');
  writeFileSync(blocker, 'x');
  const result = spawnSync(process.execPath, [CLI, 'config', 'set', 'autoFix', 'true'], {
    encoding: 'utf8', env: { ...process.env, SWAG_SCAN_SETTINGS: join(blocker, 'settings.json') },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not save your settings/);
  assert.doesNotMatch(result.stderr, /ENOTDIR: not a directory, (open|mkdir)/);
});

function repoWithBlockedSwagDir(context) {
  const repo = scratch(context, 'swag-write-repo-');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(repo, '.swag-scan'), 'a file where the folder should be');
  return repo;
}

test('`swag-scan dashboard` says it could not write the live view page instead of printing a raw ENOTDIR', (context) => {
  const repo = repoWithBlockedSwagDir(context);
  const result = spawnSync(process.execPath, [CLI, 'dashboard', '--repo', repo], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Swag Scan could not finish: it could not write the live view page under /);
  assert.match(result.stderr, /Next step:/);
  assert.doesNotMatch(result.stderr, /ENOTDIR|EEXIST:/);
});

test('`swag-scan report` says it could not write the report instead of printing a raw ENOTDIR', (context) => {
  const repo = scratch(context, 'swag-write-report-');
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  writeFileSync(join(repo, 'b.ts'), 'export const b = 2;\n');
  git('add', '-A');
  git('commit', '-qm', 'change');
  const env = { ...process.env, SWAG_SCAN_SETTINGS: join(repo, 'settings.json') };
  const ran = spawnSync(process.execPath, [CLI, 'run', '--repo', repo, '--base', 'main'], { encoding: 'utf8', env });
  assert.equal(ran.status, 0, ran.stderr);
  // The kept copy of the report goes to .swag-scan/reports/: a file with that name blocks it.
  rmSync(join(repo, '.swag-scan', 'reports'), { recursive: true, force: true });
  writeFileSync(join(repo, '.swag-scan', 'reports'), 'a file where the folder should be');
  const result = spawnSync(process.execPath, [CLI, 'report', '--repo', repo], { encoding: 'utf8', env });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Swag Scan could not finish: it could not write the report under .*\.swag-scan/);
  assert.match(result.stderr, /Next step:/);
  assert.doesNotMatch(result.stderr, /ENOTDIR|EISDIR|EACCES/);
});

test('with no settings file at all a normal read still works (the run needs no config)', (context) => {
  const directory = scratch(context, 'swag-write-none-');
  const result = spawnSync(process.execPath, [CLI, 'config', 'show'], { encoding: 'utf8', env: { ...process.env, SWAG_SCAN_SETTINGS: join(directory, 'missing', 'settings.json') } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /using the defaults/);
});
