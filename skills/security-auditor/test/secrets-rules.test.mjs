import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// SS-104, secret rules. Each rule has a true-positive case and a harmless case, run on a real file on disk.

const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const scannerPath = fileURLToPath(new URL('../scripts/scan-patterns.mjs', import.meta.url));

function scan(files) {
  const result = spawnSync(process.execPath, [scannerPath], { cwd: workspaceRoot, encoding: 'utf8', input: JSON.stringify({ files }) });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

const added = (path, lines) => ({ path, changes: lines.map((text, index) => ({ side: 'added', line: index + 1, text })) });

/** Writes the lines to a real file (folders included) and scans it as if every line were added. */
function scanFile(context, name, lines) {
  const directory = mkdtempSync(join(tmpdir(), 'secret-rules-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join('\n'));
  return scan([added(path, lines)]);
}

const ids = (report) => report.candidates.map((candidate) => candidate.ruleId);
const flagged = (context, rule, name, lines) => ids(scanFile(context, name, lines)).includes(rule);

// Fake credentials are built at run time so this file never contains a string that looks like a real key.
const fake = {
  anthropic: `sk-ant-${'api03-'}${'abcdefghijklmnopqrstuvwx'}`,
  github: `ghp_${'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5'}`,
  aws: `AKIA${'IOSFODNN7ABCDEFG'}`,
  slack: `xoxb-${'1234567890-abcdefghij'}`,
  stripe: `sk_live_${'abcdefghijklmnopqrstuvwx'}`,
  huggingface: `hf_${'abcdefghijklmnopqrstuvwxyzABCDEFGH'}`,
  openai: `sk-${'proj-abcdefghijklmnopqrstuvwxyz123456'}`,
};

test('SEC-601 flags well-known provider keys, in any file, and never prints the value', (context) => {
  for (const [provider, key] of Object.entries(fake)) {
    const report = scanFile(context, 'src/config.ts', [`const value = '${key}';`]);
    const hit = report.candidates.find((candidate) => candidate.ruleId === 'SEC-601');
    assert.ok(hit, provider);
    assert.equal(JSON.stringify(report).includes(key), false, `${provider} key leaked into the report`);
  }
  assert.equal(flagged(context, 'SEC-601', 'notes/setup.cfg', [`token = ${fake.github}`]), true);
});

test('SEC-601 ignores placeholders and short look-alikes', (context) => {
  for (const line of ["const a = 'ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';", "const b = 'sk-your-key-here';", "const c = 'AKIA_EXAMPLE';", "const d = 'hf_token';", "const e = 'sk-short';"]) {
    assert.equal(flagged(context, 'SEC-601', 'src/config.ts', [line]), false, line);
  }
});

test('SEC-602 flags literal secrets in .env files but not templates or references', (context) => {
  const report = scanFile(context, 'app/.env', ['OPENAI_API_KEY=abcdefgh12345678', 'DEBUG=true']);
  const hit = report.candidates.find((candidate) => candidate.ruleId === 'SEC-602');
  assert.ok(hit);
  assert.equal(JSON.stringify(report).includes('abcdefgh12345678'.slice(0, 8)), false);
  assert.equal(flagged(context, 'SEC-602', 'app/.env', ['DB_PASSWORD=${DB_PASS}']), false);
  assert.equal(flagged(context, 'SEC-602', 'app/.env', ['DEBUG=true']), false);
  assert.equal(flagged(context, 'SEC-602', 'app/.env.example', ['API_KEY=abcdefgh12345678']), false);
  assert.equal(flagged(context, 'SEC-602', 'app/.env', ['API_KEY=']), false);
});

test('SEC-603 flags literal credentials in MCP configuration but not references', (context) => {
  const risky = [['{', '  "env": {', '    "GITHUB_TOKEN": "abc123secretvalue"', '  }', '}'], ['{', '  "headers": { "Authorization": "Bearer abcdefghijklmnop1234" }', '}']];
  for (const lines of risky) assert.equal(flagged(context, 'SEC-603', '.mcp.json', lines), true, lines.join(' '));
  const report = scanFile(context, '.mcp.json', ['{', '  "env": {', '    "GITHUB_TOKEN": "abc123secretvalue"', '  }', '}']);
  assert.equal(JSON.stringify(report).includes('abc123secretvalue'), false);
  const harmless = [['{', '  "env": {', '    "GITHUB_TOKEN": "${GITHUB_TOKEN}"', '  }', '}'], ['{', '  "command": "npx",', '  "args": ["-y", "server"]', '}']];
  for (const lines of harmless) assert.equal(flagged(context, 'SEC-603', '.mcp.json', lines), false, lines.join(' '));
});


// SS-142, SEC-605: JWT-shaped and five-part encrypted tokens in any file. Tokens are built at run time like the keys above.
const part = (text) => Buffer.from(text).toString('base64url');
const jwt = `${part('{"alg":"RS256","typ":"JWT"}')}.${part('{"sub":"1234567890","name":"Test User"}')}.${'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9f'}`;
const encrypted = `${part('{"alg":"dir","enc":"A256GCM"}')}..${'aB3dE5fG7hJ9kL1m'}.${'nQ5rS7tU9vW1xY3zA5bC7dE9fgH1jK3'}.${'mN5pQ7rS9tU1vW3xY5zA7b'}`;

test('SEC-605 flags a JWT in a JSON file, committed or untracked, and never prints the token', (context) => {
  for (const name of ['e2e/.auth/user.json', 'config/session.json']) {
    const report = scanFile(context, name, ['{', `  "idToken": "${jwt}",`, '  "expires": 3600', '}']);
    const hit = report.candidates.find((candidate) => candidate.ruleId === 'SEC-605');
    assert.ok(hit, name);
    assert.equal(hit.line, 2);
    assert.equal(hit.confidence, undefined, 'a real-looking token outside test paths is full confidence');
    assert.match(hit.evidence, /\[JWT redacted\]/);
    assert.equal(JSON.stringify(report).includes(jwt.slice(0, 30)), false, 'the token leaked into the report');
  }
});

test('SEC-605 also flags a five-part encrypted token, and a JWT in code or a header', (context) => {
  const report = scanFile(context, 'e2e/.auth/user.json', [`{ "token": "${encrypted}" }`]);
  const hit = report.candidates.find((candidate) => candidate.ruleId === 'SEC-605');
  assert.ok(hit);
  assert.match(hit.evidence, /\[encrypted token redacted\]/);
  assert.equal(JSON.stringify(report).includes(encrypted.slice(0, 30)), false);
  assert.equal(flagged(context, 'SEC-605', 'src/client.ts', [`const headers = { Authorization: 'Bearer ${jwt}' };`]), true);
});

test('SEC-605 ignores placeholders, short eyJ strings and look-alikes', (context) => {
  for (const line of ['"token": "eyJ..."', '"token": "eyJhbGciOi.xxx"', '"token": "eyJhbGci.abc.def"', `"token": "${part('{"a":1}')}"`, '"note": "eyJhbGciOiJIUzI1NiJ9"', `"id": "${jwt.split('.').slice(0, 2).join('.')}"`]) {
    assert.equal(flagged(context, 'SEC-605', 'session.json', [line]), false, line);
  }
});

test('SEC-605 is lower confidence in test, fixture and example paths and for obvious placeholders', (context) => {
  for (const name of ['src/__tests__/auth.json', 'fixtures/user.json', 'docs/examples/session.json', 'app/login.test.ts']) {
    const hit = scanFile(context, name, [`{ "token": "${jwt}" }`]).candidates.find((candidate) => candidate.ruleId === 'SEC-605');
    assert.ok(hit, name);
    assert.equal(hit.confidence, 'lower', name);
  }
  const placeholder = `${part('{"alg":"HS256","typ":"JWT"}')}.${part('{"sub":"xxxxxxxxxxxxxxxxxxxx"}')}.${'x'.repeat(40)}`;
  const hit = scanFile(context, 'config/session.json', [`{ "token": "${placeholder}" }`]).candidates.find((candidate) => candidate.ruleId === 'SEC-605');
  assert.equal(hit?.confidence, 'lower');
});
