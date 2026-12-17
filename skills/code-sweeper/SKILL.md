---
name: code-sweeper
description: Review code changes and pull request diffs for clean-code issues, unnecessary complexity, duplication, and verbose comments. Use before creating or reviewing a pull request.
argument-hint: Optional base ref (for example origin/main) and/or --no-fix
---

# Code Sweeper

Review additions and revisions for adherence to clean coding practices. A script collects the diff and flags repeatable patterns as *candidates*; you verify each one in context.

## Scope

- A focused review of the change, not a repository-wide style audit.
- Not for bugs (use Bug Hunter), vulnerabilities (use Security Auditor) or the long-term value of tests (use Test Tailor).
- Do not clean up or refactor code the diff did not touch.

## Configuration

Read [config.json](./config.json) first.

- `autoFix.enabled` (default `false`): fix clear, low-risk 🔴 Unclean findings. When Swag Scan runs you, the user's `autoFix` setting from `/swag-scan:config` (saved in `.swag-scan/run/summary.json` under `settings.autoFix`) decides instead of this value. `--no-fix` or `dry-run` disables all edits for this run without changing the config.
- `scan.exclude`: patterns omitted during collection and scanning. Defaults cover generated JS/TS artifacts and common prose and data files (`.txt`, `.json`, CSV, XML, YAML, TOML, databases). Adjust them when those files are part of the review.
- `scan.testFiles.patterns`: paths treated as tests, so a long `it('...')` title line is not flagged. Whether a test is worth keeping is Test Tailor's job, not this tool's.
- `scan.thresholds`: review heuristics, not hard style rules. A long function that already existed is reported only when `minFunctionChangeLines` (default 20) of its lines were added or its first line is new, and a long file only when it is new, just crossed `maxFileLines`, or grew by `minFileGrowthLines` (default 50). When Swag Scan runs the scan, the user's `maxFileLines` setting (default 1000) replaces the value here. This keeps pre-existing size out of the way of the change under review.

## Procedure

Run commands from the repository root.

```sh
TOOLS=<parent directory of this skill folder>  # sibling of review-tools-common; location-independent
CFG="$TOOLS/code-sweeper/config.json"
node "$TOOLS/review-tools-common/collect-diff.mjs" --config "$CFG" [base-ref] \
  | node "$TOOLS/code-sweeper/scripts/scan-patterns.mjs" [--no-fix]
```

1. **Collect.** Use the provided base ref, else `diff.baseRef` from the config. For a pull request, prefer its target branch. Note the resolved base commit hash and date (printed by the collector) in the report header. A `HEAD` base often yields an empty diff on a clean feature branch; do not mistake that for a reviewed diff. See the [README](../../README.md#how-the-diff-is-chosen) for how the base is resolved.
2. **Scan.** Treat the scanner's JSON as candidate locations, not verdicts. Each candidate has a rule ID, file, line, evidence, and an `enclosingFunctionChange` hint (`new`, `existing`, or `unknown`); verify the hint in context. On large diffs, narrow the review with a base ref or `scan.exclude`.
3. **Review** changed code and directly relevant nearby code for:
   - **Single Responsibility:** functions or modules that combine unrelated work.
   - **Function size:** functions that are hard to understand or test as one unit. Use `scan.thresholds.maxFunctionLines` and the `enclosingFunctionChange` hint as prompts to inspect, not automatic failures. A size lead (`SWEEP-106`, `SWEEP-112`, `SWEEP-114`) already says how much of the function this branch wrote: `addedFunctionLines` of its `functionLines`, and `functionIsNew`. Report the finding with that number (for example "this branch added 34 of its 62 lines") and do not tell the developer to check whether the function was already long: the lead has answered that.
   - **DRY:** repeated logic that can sensibly share a helper. Check directly relevant call sites for reuse; don't abstract one-off code.
   - **Simplicity:** unnecessary branches, indirection, state, nesting, or cleverness.
   - **Comments:** comments that narrate obvious code or repeat outdated behavior. Keep comments that explain intent, constraints, or non-obvious decisions. Report commented-out code and stale `TODO`/`FIXME` notes the diff adds as 🟡 Dusty; never auto-fix them.
4. **Keep related-code inspection narrow.** Start with changed lines and their immediate context. Open another file only for a concrete reuse or behavior question.
5. **Auto-fix** only when auto-fix is on (`settings.autoFix` in `.swag-scan/run/summary.json` when Swag Scan ran the scan, else `autoFix.enabled`) and `--no-fix`/`dry-run` was not given. For each 🔴 finding inside a function:
   1. Was the function new in this diff? If so, it is eligible.
   2. If it already existed, search tracked files with the same source extension for whole-word references to its name, excluding changed files. Any outside reference means downgrade the finding to 🟡 Dusty and do not fix it.
   3. Preserve behavior and public APIs.
   4. If the finding is subjective or the behavior unclear, leave the code unchanged and report it as 🟡 Dusty.
   5. Run the narrowest relevant test or validation after changes.
6. **Report** using the format below.

## Report

Header: the resolved base (hash and date) and whether auto-fix is enabled. Then these sections, in this order:

- **🔴 Unclean:** obvious cleanup items with clear evidence. Auto-fixed by default when safe and enabled.
- **🟡 Dusty:** plausible cleanup that may be acceptable as-is. Never auto-fix.
- **🟢 Clean:** specific changed areas you actually reviewed that follow the criteria. Do not imply exhaustive coverage. If none can be responsibly identified, write `No specific areas to report.`
- **⚪ Unchecked:** changed files in a language the tools cannot read (only JavaScript, TypeScript, C#, Python and Swift are supported). List them from `coverage.unchecked`, and begin the report with the `coverage.line` text. Never put an unchecked file under 🟢 Clean, and never say the change is clean overall when files are unchecked.

Each item includes the rule ID (when applicable), file and line, concise evidence, why it matters, and a concrete recommendation. Don't repeat an issue across sections. An empty section reads `None found.`

End with every edit made, as a concise list, or `No files changed.`
