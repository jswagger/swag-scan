---
name: bug-hunter
description: 'Review a code diff for regressions and new bugs introduced by the change: removed guards, dropped awaits, changed contracts and boundaries, broken callers, and edge cases implied by the ticket. Use before opening or merging a pull request.'
argument-hint: 'Optional base ref (e.g. origin/main), --ticket <id-or-path>, --ticket-dir <dir>'
---

# Bug Hunter

A regression safety net for a change set. It answers one question: **what did this change break that was working before, and what new bugs did it introduce?** Node scripts collect evidence and rank it so the agent reads only compact, high-risk packets, then the agent judges what scripts cannot.

## What this is not

- **Not a linter or type checker.** Do not report anything a compiler, `tsc`, ESLint, ruff, mypy/pyright, Roslyn analyzers, or Sonar would already flag in CI. Do not report style, naming, or cleanliness (use Code Sweeper) or vulnerabilities (use Security Auditor).
- **Not a whole-repo audit.** Pre-existing problems on lines the diff did not touch are out of scope unless the change makes them reachable or breaks a caller.
- Stability wins every tie: if changed logic looks risky but is unproven, report it as 🟡 Suspicious instead of dropping it.

## Configuration

Read [config.json](./config.json) first. Key settings:

- `autoFix` (default `false`): a hard gate. When `false`, **never edit any file**. When `true`, fix only 🔴 Probable Bugs where the correct fix is unambiguous, never 🟡, then tell the user to run their tests.
- `diff.maxDiffBytes` (default 102400): size gate; see step 2.
- `repositoryContext`: `null` skips it. Otherwise `{ fileNames, maxLinesPerFile, maxTotalLines }`; matching files are searched from each changed file's folder up to the repository root, with the five nearest unique files included at most.
- `ticketContext`: optional `{ path, ticketName, maxLines }`. The ticket is chosen from `--ticket` (an ID such as `PROJ-123`, or a path to a file), else `ticketName`, else the ID in the branch name (`feature/PROJ-123`). An ID is looked up as `<ID>.md` or `.txt` in the first ticket folder set of: `--ticket-dir`, `SWAG_SCAN_TICKET_DIR`, `ticketFolder` in `~/.swag-scan/settings.json`, `ticketContext.path`. With a user-level folder set, `ticketContext` can stay `null`. No path is built in.
- `rules.disabled`, `rules.severityOverrides`, and inline `bug-hunter-ignore[: RULE]` comments tune script noise.
- `models.<agent>.basic` / `.advanced`: preferred model selectors for your agent (`claude` or `copilot`); `null` or missing means the agent's default model. If model-selectable subagents are unavailable or the entry is unset, do both passes yourself and do not claim a model switch.
- `report.outputDir` (default `.bug-hunter/reports`): where reports are written when Bug Hunter runs on its own. Keep `.bug-hunter/` out of git with `.git/info/exclude` (or `.gitignore`). Under Swag Scan, reports go to `.swag-scan/reports/<commit>/`.

## Procedure

Run commands from the repository root. Keep intermediate JSON in `.bug-hunter/run/` and let every later step reuse it; never recollect the diff.

```sh
TOOLS=<parent directory of this skill folder>  # sibling of review-tools-common; location-independent
CFG="$TOOLS/bug-hunter/config.json"; S="$TOOLS/bug-hunter/scripts"; RUN=.bug-hunter/run
mkdir -p "$RUN"
node "$TOOLS/review-tools-common/collect-diff.mjs" --config "$CFG" [base-ref] > "$RUN/diff.json"
node "$S/check-diff-size.mjs"  --config "$CFG" --diff "$RUN/diff.json"
node "$S/gather-context.mjs"   --config "$CFG" --diff "$RUN/diff.json" [--ticket ID_OR_PATH] [--ticket-dir DIR] > "$RUN/context.json"
node "$TOOLS/review-tools-common/cache.mjs" check --tool bug-hunter --config "$CFG" --diff "$RUN/diff.json" --context "$RUN/context.json" [--fresh] > "$RUN/cache.json"
node "$S/scan-patterns.mjs"    --config "$CFG" --diff "$RUN/diff.json" > "$RUN/scan.json"
node "$S/find-callers.mjs"     --config "$CFG" --diff "$RUN/diff.json" --scan "$RUN/scan.json" > "$RUN/callers.json"
node "$S/build-packets.mjs"    --config "$CFG" --diff "$RUN/diff.json" --scan "$RUN/scan.json" --callers "$RUN/callers.json" [--budget-bytes N] > "$RUN/packets.json"
```

1. **Collect.** Use the provided base ref, else `diff.baseRef`. If the diff is empty, report that and stop.
2. **Size gate.** Run `check-diff-size` and follow its `decision` (it measures the changed-line text, not the collector's JSON, which is about twice as large). `proceed`: continue. `ask`: show the user its `warning` and the largest files, and ask whether to review in full or only the highest-risk changes; for the latter, pass `--budget-bytes` (use `diff.maxDiffBytes`) to `build-packets`. `review-riskiest`: this is an unattended run (`--non-interactive`, `SWAG_SCAN_NONINTERACTIVE=1`, or `CI`), so never ask. Pass `--non-interactive --budget-bytes <budgetBytes>` to `build-packets`, and state its `notice` in your summary. In every case omitted packets are disclosed in the report. Run `check-diff-size` with `--non-interactive` whenever no one is available to answer, and never wait on a prompt in that case.
   **Cache.** After `context.json`, read `cache.json`. If `hit` is true, return `entry.summary` and the paths in `entry.reports` with the `reason`, and stop: nothing has changed since that review. A miss continues normally. `--fresh` (the user asks to re-run) forces a miss. Nothing is cached while there are uncommitted changes.
3. **Context.** `context.json` holds repository and ticket context (empty when those settings are null). Treat repository context as guidance on local patterns and invariants. `ticket.content` is already limited to the ticket's title, description and acceptance criteria; implementation or development logs are removed on purpose because they describe what was built and bias a review, so never go looking for them. Treat that content as context for the intent of the ticket: use it, and anything labeled Acceptance Criteria, to understand why the code was changed and to explain why a finding matters. Do not track, score or report the status of acceptance criteria. Note any `notes` entry (for example, ticket not found) in the final summary.
4. **Triage (basic model).** For each packet in `packets.json` (already ranked by risk), decide whether each `findings` entry is a true positive in context. Look at `callers` for any `SIGNATURE_CHANGED` hint: does an outside caller still rely on the old contract? Record dismissed findings with a reason. A `confidence: "low"` hint is never reported on its own; surface it only if you confirm it.
   A packet with `kind: "deleted-file-references"` has no diff rows: it lists the places (`references`: file, line, text) where the rest of the tree still names a file this branch deleted or moved away. For each reference, open the file and decide whether it is a live import, path or config entry that now breaks (report it as a probable bug, naming the reference's file and line) or only a mention, such as a comment or an unrelated word (dismiss it with a reason). `omittedReferences` says how many more were left out; mention that number if you report from this packet. Indirect references (config keys, dynamic imports) are not searched, so do not say the deleted file has no other users.
5. **Deep review (advanced model).** Review every remaining packet, highest risk first. Load only the [references](./references/) files for languages in `repository_type`:
   - [javascript-typescript.md](./references/javascript-typescript.md)
   - [csharp.md](./references/csharp.md)
   - [python.md](./references/python.md)
   - [swift.md](./references/swift.md)

   For each packet, ask:
   - **Regression:** what behavior existed before the change, and which inputs, states, or callers get a different result now? Compare the `-` and `+` rows directly.
   - **Null and undefined:** for each new or changed function, what happens when each parameter, property, or lookup result is null/undefined/empty, and is that handled the way surrounding code expects?
   - **Surrounding logic:** the packet shows ±context lines. Read the code before and after the hunk to confirm the existing logic paths still hold. Open the full file only when the packet is not enough.
   - **Ticket intent:** does anything the ticket describes, including its acceptance criteria, make this change look wrong or incomplete? Use it for reasoning, never as a checklist.
   - **What the user actually sees:** when a failure scenario depends on how something renders (for example "the dialog opens with no text"), open the code that decides whether it renders at all, such as `message ? <Dialog/> : null`, before you write the evidence. A guard at the call site can turn "shows an empty dialog" into "shows nothing". Name what you read.
   - **Tests:** if `signals.logicChangedWithoutTests` is true, say which changed behavior has no test coverage in this diff.

   Read each packet once; do not re-derive script output.
6. **Classify and write findings.** Use the structure below. Every 🔴 needs a concrete failure scenario (specific input or state, and the wrong result). Every 🟡 needs the one specific thing to verify. No generic advice. Merge duplicates, and keep one entry per root cause.

   **Severity.** Use 🔴 for a failure that happens on a normal path, loses or corrupts data, or is exploitable. A problem that only happens on an error path (a network failure, a server error, a rare response shape) and ends in a missing message, a silent failure or an unhandled rejection is 🟡 unless it also loses data or leaves the screen unusable. Say in the evidence which path triggers it, so the rating can be checked.
7. **Auto-fix** only if `autoFix` is `true` and only 🔴 items with an unambiguous fix; mark them `autoFixed: true` with `fixNote`. Run the narrowest relevant test afterward.
8. **Write the report.** Save your findings to `.bug-hunter/run/findings.json` and run:

   ```sh
   node "$S/write-report.mjs" --config "$CFG" --input "$RUN/findings.json" --scan "$RUN/scan.json" --packets "$RUN/packets.json"
   ```

   Then record the run so an identical re-run is instant (skip this if `cache.json` has `"cacheable": false`):

   ```sh
   node "$TOOLS/review-tools-common/cache.mjs" store --tool bug-hunter --key <key from cache.json> --report <markdown path> --report <json path> --summary "<one-line summary>"
   ```

   It prints the markdown path (for the human) and JSON path (for agents). It rejects findings missing a scenario or check, so fix and re-run on error. Return both paths and a short summary. When running as a subagent, return the JSON path as the primary result.

## Findings structure

```json
{
  "probable_bugs": [{
    "title": "Null user no longer handled in render path",
    "file": "src/ui.js", "line": 42, "rule": "REMOVED_GUARD",
    "summary": "The guard that returned early for a missing user was removed.",
    "snippet": "- if (user === null) return;",
    "scenario": "loadUser(5) returns null for deleted users; render(user) then throws on user.name.",
    "recommendation": "Restore the guard or make render null-safe."
  }],
  "suspicious": [{
    "title": "Retry limit changed from 3 to 0",
    "file": "src/user.js", "line": 11, "rule": "BEHAVIOR_CHANGE_PAIR",
    "check": "Confirm that disabling retries is intended; callers in jobs/sync.js rely on at least one retry."
  }],
  "clean": [{ "area": "src/pay.js totals", "note": "boundary handling unchanged; tests updated" }],
  "dismissed_script_findings": [{ "rule": "REMOVED_GUARD", "file": "a.js", "line": 3, "reason": "guard moved into caller" }]
}
```

- 🔴 **Probable Bugs:** logic that appears to truly cause a regression or bug.
- 🟡 **Suspicious:** not proven, but likely enough to cause unintended consequences. Over-report here and let the developer decide. The markdown shows the first 15; the JSON keeps all, so order them by likelihood.
- 🟢 **Clean:** specific changed areas you actually reviewed and found sound. Never imply exhaustive coverage.
- **⚪ Unchecked:** changed files in a language the tools cannot read (only JavaScript, TypeScript, C#, Python and Swift are supported). List them from `coverage.unchecked`, and begin the report with the `coverage.line` text. Never put an unchecked file under 🟢 Clean, and never say the change is clean overall when files are unchecked.

## Script output reference

`scan-patterns` rules are change-based signals, not a lint set: `REMOVED_GUARD`, `REMOVED_AWAIT`, `REMOVED_ERROR_HANDLING`, `REMOVED_CLEANUP`, `MISSING_RELEASE` (JavaScript/TypeScript loading-state completion paths), `REMOVED_EARLY_EXIT` (hint), `BEHAVIOR_CHANGE_PAIR`, `SIGNATURE_CHANGED` (hint; feeds `find-callers`), `DELETED_FILE_REFERENCE` (hint; a file the diff did not touch still names a deleted or moved-away file), `REMOVED_TEST_ASSERTION`, `TEST_DISABLED`. Caller matching is by name, so treat `callers` as leads. Hunks that only touch comments, imports, blank lines, or formatting are skipped. All scripts use Node.js built-ins only.

Run the script tests with `node --test "$TOOLS/bug-hunter/test/*.test.mjs"`.
