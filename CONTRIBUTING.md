# Contributing to Swag Scan

Thanks for taking a look. Swag Scan is in beta, so the most useful contributions are real-world reports: a false positive, a bug it missed, or a run that broke. Use the [issue templates](https://github.com/jswagger/swag-scan/issues/new/choose) for those. Code changes are welcome too. This page covers how the repo works so a pull request fits in.

## The rules that don't bend

These are the claims in [docs/TRANSPARENCY.md](docs/TRANSPARENCY.md). A change that breaks one won't be merged.

- **No third-party code.** No `package.json`, no installs. Every import is a `node:` built-in or a relative path.
- **No network from the scripts.** No `fetch`, `http`, `https`, `net` or URLs. No telemetry.
- **Read-only git.** Scripts may run only the read-only commands listed in TRANSPARENCY, without a shell. Nothing commits, checks out, fetches or pushes.
- **Writes stay in `.swag-scan/`** (and `~/.swag-scan/settings.json` for settings). The one exception, the `.git/info/exclude` line, is documented.
- **The reviewers stay report-only.** Only the Inspector can edit source, and only with auto-fix on.

If your change adds a command, a read or a write, update `docs/TRANSPARENCY.md` and `docs/REFERENCE.md` in the same pull request.

Quick self-check for imports:

```bash
grep -rnoE "(from|import\() *['\"][^'\"]+['\"]" skills claude-code hooks bin scripts \
  --include=*.mjs --include=*.js --exclude-dir=test | grep -vE "['\"](node:|\.)"
```

It should print nothing. (Test folders are skipped because some tests hold import-looking strings as fixtures.)

## Run the tests

You need Node 22 or 24 (CI runs both) and git. Nothing to install.

```bash
node --test \
  "skills/bug-hunter/test/*.test.mjs" \
  "skills/code-sweeper/test/*.test.mjs" \
  "skills/security-auditor/test/*.test.mjs" \
  "skills/review-tools-common/test/*.test.mjs"
```

If a new tool adds its own `skills/<tool>/test/` folder, add it to this command, to `.github/workflows/test.yml` and to the Tests section of `docs/REFERENCE.md`.

The agent files in `agents/` are generated from `skills/review-tools-common/personas/`. Never edit them by hand. After changing a persona or an agent spec, regenerate and check:

```bash
node scripts/build-agents.mjs          # regenerate agents/*.md
node scripts/build-agents.mjs --check  # exits 1 if anything is out of date
```

## Branches, commits and pull requests

- Branch off the latest `main`. Name it with a type prefix and, if there is one, the ticket ID: `feat/ss-123-short-name`, `fix/...`, `chore/...`.
- Start each commit subject with the type and ticket ID, for example `feat(SS-123): add a rule for ...`.
- Open the pull request against `main`. Say what changed and why, and list anything you deliberately left out. Paste the real test counts from your run.

## Versions and the changelog

Every pull request raises the version. Swag Scan stays below 1.0.0 while it's in beta.

- The version lives only in `.claude-plugin/plugin.json`.
- A new feature, or anything that renames or removes a command, flag or setting, raises the minor number (0.9.0 to 0.10.0). A fix, docs or chore change raises the patch number (0.9.0 to 0.9.1).
- Add an entry at the top of `CHANGELOG.md` headed `## <version> - <ticket ID>`, written for users, not for maintainers.
- `skills/review-tools-common/test/version.test.mjs` fails if the two disagree.

## Adding a scanner rule

Rules are deterministic leads, not verdicts. A reviewer still judges every one. A good rule is narrow, explains in plain words what could go wrong, and has a harmless case that it stays quiet on.

1. **Write the rule where its tool keeps them.**
   - **Bug Hunter** (Analyst): `skills/bug-hunter/scripts/lib/rules-regression.mjs`. IDs are upper snake case, such as `REMOVED_GUARD`.
   - **Code Sweeper** (Inspector): `skills/code-sweeper/scripts/scan-patterns.mjs`, with `ruleId: 'SWEEP-1xx'`.
   - **Security Auditor** (Security Guard): a simple pattern goes in the `rules` table in `skills/security-auditor/scripts/scan-patterns.mjs` with an `id`, `family` and `description`. A rule that needs more than a regex goes in the matching rule file next to it (`csharp-rules.mjs`, `typescript-rules.mjs`, `python-rules.mjs`, `secrets-rules.mjs` and so on). Register its id, family and languages in `extraRuleFamilies`, so the coverage line can say which rule families ran.
2. **List it in the catalog.** Bug Hunter and Code Sweeper rules must be added to `RULE_CATALOG` in `skills/review-tools-common/rule-catalog.mjs` (with `languages` if the rule doesn't apply to all four). `rule-catalog.test.mjs` fails if the catalog and the script disagree.
3. **Test both sides.** Add at least one case the rule should flag and one harmless look-alike it should ignore, in the tool's `test/` folder. The existing `*-rules.test.mjs` files show the pattern.
4. **Never print a secret.** If a rule can match a credential, redact the value in the evidence, as `secrets-rules.mjs` does, and assert the redaction in a test.
5. **Document it.** Add a row to the tool's rule table in `docs/REFERENCE.md` (rule, what it looks for, how it's reported). If the reviewer should know how to judge it, add a line to the tool's `SKILL.md` checklist. Mark noisy rules as lower confidence.
6. **Version and changelog**, as above. A new rule is a feature, so it raises the minor number.

## Reporting a false positive or a missed finding

These reports tune the rules more than anything else. Use the **False positive / missed finding** template and include:

- the smallest diff snippet that shows it (scrub anything private),
- the reviewer and rule ID from the report (for example `SG-1 · SEC-101`),
- what you expected instead.

## Security problems in Swag Scan itself

If you find a way to make Swag Scan run a command, read or write a file, or reach the network beyond what TRANSPARENCY lists, please don't open a public issue with the details. Open an issue that only says you have a security report, and we'll find a private way to share it.

## License

By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).
