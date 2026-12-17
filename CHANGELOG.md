# Changelog

Swag Scan follows [semantic versioning](https://semver.org). It is in beta, so it stays below 1.0.0: a new feature or a change that renames or removes something raises the minor number (0.1.0 to 0.2.0), and a fix, docs or chore change raises the patch number (0.1.0 to 0.1.1). The version lives in `.claude-plugin/plugin.json`, and every pull request raises it and adds an entry here, newest first.

## 0.15.1 - SS-127

Preparation for the Anthropic plugin directory. Nothing about what a scan finds changes.

- **Listing fields.** `plugin.json` now has `documentationUrl`, `supportUrl` (GitHub issues) and `privacyPolicyUrl`, which points at a new short Privacy section in `docs/TRANSPARENCY.md`. It also declares `"network": { "hosts": [] }`, because Swag Scan makes no network calls. Claude Code older than 2.1.328 ignores that line.
- **Plain errors when a write is blocked.** `/swag-scan:config` and `swag-scan config set` now say what could not be saved and how to get around it (allow `~/.swag-scan` in Claude Code's sandbox, or set `SWAG_SCAN_SETTINGS` to a file inside your project), instead of a raw `ENOTDIR` or `EPERM`. `swag-scan report` and `swag-scan dashboard` say "Swag Scan could not finish: it could not write ..." with a next step. `/swag-scan:run` is unchanged and still needs no saved settings.
- **Troubleshooting note in the README** for Claude Code's sandbox: what it blocks (the settings file, a browser launch), where the live view path is always printed, and the setting that fixes each. The README now also lists the two things that happen on their own (the live view opening, and the two progress hooks).
- **`swag-scan dashboard --detach`** now prints the watcher's process id, so it can be stopped by hand.
- **Not decided yet.** README images (HTML `<img>` tags, which the directory may hold for review), the `bin/` folder (Claude Code only), `.gitattributes`, and a support contact email are waiting on the directory portal's Validate report and on Jeremy.

## 0.15.0 - SS-142

Quick fixes from the first side-by-side comparison, plus a check for what a deletion leaves behind.

- **Bold and italic work around code spans in the HTML report.** A line like `**the `foo` call**` no longer shows stray asterisks.
- **Size leads say how much the branch added.** A long-function lead (SWEEP-106, SWEEP-112, SWEEP-114) now reads "this branch added X of its Y lines (the function is new / already existed)", so a large old function that only grew a little is not mistaken for new bloat. Thresholds are unchanged. The Inspector is told to weigh this.
- **Bug Hunter checks deleted and moved-away files.** The collector now reports removed and renamed files. For each, the new rule `DELETED_FILE_REFERENCE` searches the repo (`git grep`, including untracked files) for leftover imports and path references, and the Analyst gets one packet per deleted file. Noise is limited: generic names like `index` only count as a path-like reference, hits in other deleted or moved files are ignored, and each file shows at most 10 leads. The coverage line says how many files were checked, how many are still referenced, and how many could not be searched. It does not find indirect references such as `paths.proxySetup` or dynamic imports. New config block `deletedFiles` in the Bug Hunter config.
- **New rule `SEC-605`.** A JWT-shaped token (three parts) or an encrypted-token shape (five parts) saved in any file, committed or not, is flagged and redacted in the report. Test, fixture and example paths and placeholder values get lower confidence.
- **Each finding says where its file is.** The report shows "in branch diff" or "untracked, not committed" next to a finding. It is worked out from the diff files at report time, never taken from the model.
- **Live view no longer talks after the closing message.** `swag-scan dashboard --detach` starts the watcher in its own process and returns at once. `/swag-scan:run` uses it as a normal command instead of a background task, so Claude Code has nothing to announce when the live view ends. The watcher still stops by itself when the scan ends (or after 30 minutes with nothing to show).
- **Not verified.** SEC-605's five-part shape was written from documentation and has not been checked against a real Cognito `e2e/.auth/user.json`. A scrubbed sample would settle it.

## 0.14.0 - SS-135

Fewer permission prompts, and a closing message that tells the truth. A spike on Windows showed that the reviewers' prompts came from reading files in the plugin folder and from running several scripts one at a time, while the one command `swag-scan` could be allowed with a single rule.

- **One command to save findings.** `swag-scan save-findings --agent <id>` takes the reviewer's findings as a heredoc, checks them and saves them. The Analyst's Bug Hunter report is written by the same command (`--format bug-hunter`), so the three separate save steps are gone.
- **No more reads from the plugin folder.** Each reviewer's review steps and, for the Analyst, all four language guides are now written into its agent file. Nothing was cut: the whole text of each skill is kept, and only the script lines, the titles and the "read config.json" line are replaced. The Analyst's prompt is about 10 KB larger as a result, and a reviewer that stops early (a stored review, or nothing to look at) still carries it.
- **One rule is enough.** README and `swag-scan doctor` show it: add `Bash(swag-scan *)` to `permissions.allow` in a Claude Code settings file. Swag Scan never writes your settings. The rule also matches `swag-scan config set`, and source edits with auto-fix on will still ask.
- **A closing message from the report command.** `swag-scan report` prints it, and the run skill shows it as is and adds nothing. A full run with items ends "🎊 Success! Swag Scan finished, and the report is complete ✅. Would you like to validate the N items found?". Zero items, an agent that did not report, or unchecked files never say "Success" or "complete": the message says what was not reviewed and points to Coverage.
- **Not tried yet.** A full live run on Windows with the rule in place. The tests cover the commands, the guard hook and the generated agents.

## 0.13.3 - SS-119

The Inspector now catches leftover debugging and commented-out code in TypeScript and JavaScript. The public demo repo (`swag-scan-demo`) planted a cleanup item in TypeScript, a `console.log` and a commented-out block, and the first real run missed it: the Inspector had no leads, so it did no model review. Swift already had this check; TypeScript and JavaScript did not.

- **New rule `SWEEP-116`.** A new `console.log`, `console.debug`, `console.info`, `console.trace`, `console.dir` or `console.table` call, or a `debugger` statement, and (lower priority) runs of commented-out code. `console.error` and `console.warn` are left alone, and so are test files, TODO and lint-directive comments, and prose comments.
- **Still not caught.** An unused import and a duplicate copy of a helper (the other two planted cleanup items) are not covered yet, so the demo's cleanup row will still be only partly found.

## 0.13.2 - SS-136

The Security Guard's coverage line now names the rules that found something. Before, it said only "3 of 40 rules found something", which could not be checked against the code. It now reads, for example, "3 of 40 rules found something (SW-602, SW-605, SW-606)". When no rule matched, the line is unchanged. This is the second and last part of SS-136 that changes code; the Swift security check itself was verified on a scratch branch and needs no change.

## 0.13.1 - SS-136

The report is now honest about the files it counted and the leads it set aside. This is the first half of the Swift feedback follow-ups (file counts and dismissed leads); the Swift security check is still to be verified on a real Swift run.

- **Files are named, not just counted.** The Coverage section now lists every excluded file with the reason (for example "matches scan.exclude in your config"), every non-code file the scan read as data (such as `Info.plist`), and any file one agent did not read (for example a test file the Security Guard skips). The coverage line itself names up to three non-code files instead of saying only "1 file of data or docs".
- **File counts are stated.** A new "Files" line gives changed, excluded and scanned for each agent, or says they are the same for all. If agents ever disagree, the report shows each agent's own numbers.
- **Dismissed leads are visible.** Leads an agent looked at and set aside appear under "Dismissed leads" with file, line, rule, agent and reason, as a compact list (the first 25; the rest are in `report.json`). Before this they were saved but never shown.

## 0.13.0 - SS-130

Some changes now always get a model review, even when the scripts find no leads. Before this, an agent with 0 leads was skipped, so a new endpoint, an authorization change or a query on one user's data could pass with nobody looking at it.

- **New endpoints always get a review.** A new route, controller action, minimal API endpoint, Next.js route handler, tRPC procedure, Flask, FastAPI or Django REST view, or Django `urls.py` entry sends its diff to the Analyst and the Security Guard. This covers C#, TypeScript, JavaScript and Python.
- **The Security Guard also always gets** an edited endpoint, any change inside a C# controller, a change to an authorization attribute, filter, guard or permission (including a removed one), and a query on user-scoped data (a user, owner, tenant or account id in the same change, including a dropped filter).
- **Swift logic goes to the Analyst.** New validation, date and time handling, comparisons against a limit or cutoff, and error paths are reviewed even when the pattern rules find 0 leads.
- **The report says why.** An agent that ran because of a trigger is described as, for example, "Reviewed anyway because of an always-review trigger: new endpoint". The scan summary, the progress lines and the live view say it too, and `summary.json` records `triggers` for each agent.
- **Nothing else changes.** The Inspector has no triggers, test files never trigger, and an agent with no leads and no trigger is still skipped. The triggers are found by scripts, so they use no model tokens, and the changed lines are saved to `.swag-scan/run/<agent>-triggers.json` inside your clone.

## 0.12.1 - SS-129

Fixes from a real Swift run, where a "report-only" run edited a source file and some report lines were misleading.

- **Honest mode label.** With auto-fix on, the scan header now says so ("scripts report-only · auto-fix ON, so the Inspector may edit files in the review step") instead of just "report-only". `summary.json` records `mode: "auto-fix"` in that case.
- **The report shows what auto-fix changed.** Every report says whether auto-fix was on or off. When the Inspector edited files, the report lists them and shows the diff (capped at 300 lines) under "Done for you".
- **Auto-fix never changes behavior.** The Inspector's instructions now rule out fixes that alter what the code does, such as turning a force unwrap into a `guard` that returns early. Those are reported for you to decide.
- **No stale cache after auto-fix.** A review in which the Inspector edited files is no longer stored for reuse, so undoing the edits cannot bring back a report that says they were made.
- **Guessed tickets are labelled.** When the ticket id only came from the branch name and no ticket file was found, the scan summary and the report header say so, and that no acceptance criteria were checked.
- **Grammar.** "1 item that need your decision" now reads "1 item that needs your decision".

## 0.12.0 - SS-108

Test Tailor: a new tool that judges whether the unit tests in your change are worth keeping.

- **Test Tailor joins the Inspector.** The Inspector now carries two tools, Code Sweeper and Test Tailor, and reviews both sets of leads in one run. The summary, the live view and the report name both, and the step count for the Inspector covers both tools.
- **Three buckets for tests.** 🔴 Excessive (duplicate cases, copy-pasted fixtures, overlap), 🟡 Loose (no real assertion, trivial assertions, big unnecessary setup) and 🟢 Perfect Fit (sharp, focused, robust assertions). Each 🔴 or 🟡 test gets a recommendation: remove it, condense it into another, or sharpen it.
- **Only tests you added or edited.** A test your branch did not touch is never judged. A new test is compared with the tests already in its file, so a copy of an old one is found.
- **Ticket-specific tests are flagged.** A test that names a ticket ID, mentions a ticket or acceptance criteria in a comment, or only proves one ticket's work, is raised as a removal candidate once the ticket ships.
- **Python, JavaScript and TypeScript.** `pytest` and `unittest` tests, and `jest`, `vitest`, `mocha` and `node:test` tests. C# and Swift tests are listed as not judged yet.
- **Extra leads from the outside review.** A test file that mocks the module it tests, and an assertion swapped for a weaker one in the same edit, are now leads. Deleted assertions and skipped tests were already Bug Hunter leads, so they are not repeated.
- **Report only.** Test Tailor never edits or deletes a test, even with auto-fix on.
- **README coverage table.** The "What it checks" table has two new rows for tests: Test Tailor judges TypeScript, JavaScript and Python tests, and C# and Swift tests are not judged yet.
- **Moved out of Code Sweeper.** Test analysis is gone from Code Sweeper: `SWEEP-108`, `SWEEP-109` and `SWEEP-110` no longer exist, and neither does the `tests.removeLowValue` setting in its `config.json`. If you set that key, it is now ignored. Test Tailor's rules are `TT-101` to `TT-109` (see the reference).
- **Not in this release.** Mutation testing (for example Stryker) would need a third-party dependency, so it is not included. C# test support is its own ticket.

## 0.11.0 - SS-128

Swift support for the Security Guard. Swift is now reviewed by all three reviewers.

- **Swift rules (`SW-601` to `SW-611`).** Secrets in `UserDefaults`, `@AppStorage`, `kSecAttrAccessibleAlways` and unprotected files; a `URLSession` delegate that trusts every certificate; App Transport Security switched off in a plist; secrets in `print`, `NSLog` and `privacy: .public` logs; `NSKeyedUnarchiver` without secure coding; SQL and `NSPredicate(format:)` built from strings; web view JavaScript or HTML built from variables; deep-link URLs loaded into a web view with no host check; weak hashes and ciphers; non-cryptographic random numbers for tokens; and a biometric prompt used as the only gate. Rules that need context are lower-confidence leads. The default `Logger` privacy and a delegate that evaluates the trust are not flagged.
- **Secrets.** `.xcconfig` and `.plist` files are now read. New `SEC-604` flags a literal secret in an `.xcconfig` build setting (or, at lower confidence, a plist). `SEC-601` no longer reports the Google API key in a Firebase `GoogleService-Info.plist`, which ships in every build by design.
- **Supply chain.** `SUP-606` now covers new `Package.swift`, Podfile and `project.pbxproj` dependencies. New `SUP-608` flags unpinned Swift packages and pods (a branch, a git source with no tag or commit, an `http://` URL). New `SUP-609` flags a new or changed run-script build phase in `project.pbxproj`. Nothing is downloaded: it only reads the changed files.
- **Docs.** The README, the reference, the Security Guard instructions and the transparency page describe the Swift rules and the Apple files that are read.

## 0.10.0 - SS-128

Swift support for the Analyst and the Inspector. The Security Guard reads Swift files for secrets only; its Swift rules arrived in 0.11.0.

- **Swift is a supported language.** `.swift` files are reviewed instead of listed as ⚪ Unchecked, and the coverage line and the "no supported language" message name Swift. Objective-C stays ⚪ Unchecked. Apple project files (`Info.plist`, `.xcconfig`, entitlements, storyboards, string and asset catalogs, `Package.resolved`) count as data, so they no longer show up as unread code.
- **Analyst.** The regression rules read Swift: a removed `guard let`, `if let`, `?.`, `??` or `nil` check; removed `await`, `do`/`catch`, `defer`, observer removal or `invalidate()`; a changed `func` contract, including `throws`; a one-token change such as `>` to `>=` or `..<` to `...`; and removed or disabled XCTest and Swift Testing checks (`XCTAssert*`, `XCTSkip*`, `#expect`, `#require`, `.disabled`). Only `public` and `open` declarations count as removed exports. A new `references/swift.md` checklist covers concurrency, retain cycles, SwiftUI view identity, `Codable` and persistence changes, and API availability.
- **Inspector.** Three Swift rules. `SWEEP-113`: a new `!`, `try!` or `as!`, a `catch` that is empty or only prints, and (lower priority) a `try?` whose result is discarded; `@IBOutlet` and other implicitly unwrapped declarations and test files are skipped. `SWEEP-114`: a long `func`, `init`, `deinit` or computed property, including a SwiftUI `body`. `SWEEP-115`: a leftover `print`, `debugPrint`, `dump` or `NSLog`, and (lower priority) commented-out code; code inside `#if DEBUG`, `main.swift` and `Package.swift` are skipped.
- **Config.** `Pods/`, `Carthage/`, `.build/`, `DerivedData/` and generated Swift (`*.generated.swift`, `*.pb.swift`) are excluded, and the Analyst and Inspector also skip `*.xcodeproj/`. `*Tests.swift`, `*Test.swift` and `Tests/` count as tests.
- **Fixed.** In the Analyst, a line starting with a Swift macro or directive (`#expect`, `#if`, `#available`) is no longer treated as a `#` comment.

## 0.9.4 - SS-118

A clearer install section in the README. Nothing in the plugin itself changed.

- **Install as four steps.** "Install" and "Quick start" are now one "Install and first run" section: add the marketplace, install the plugin, restart Claude Code, then go to your repository and run `/swag-scan:run`. Each step has one block to copy.
- **What you should see.** The first-run step now says what appears: the scan summary, the live view, and where the report is saved.
- **Uninstall.** A new section covers the `/plugin uninstall` command and the few things Swag Scan leaves behind: `~/.swag-scan/`, a repository's `.swag-scan/` folder, and the `.swag-scan/` line in its `.git/info/exclude`.
- **"If something is wrong" moved up.** It now sits directly under the steps and leads with `swag-scan doctor`.
- **Emoji in the coverage table.** The "What it checks" table now uses ✅, ⚠️ and ❌ instead of the words Covered, Partial and Not covered, with a one-line key above it.

## 0.9.3 - SS-117

A coverage table in the README. Nothing in the plugin itself changed.

- **"What it checks" table.** It replaces the long "Supported languages" paragraph. For each kind of file it says whether the Analyst, Inspector and Security Guard cover it, partly cover it, or don't, checked against the scripts and rules on `main`.
- **Plain limits.** Directly under the table: Swag Scan flags potential issues and does not certify code as safe. Notes explain what "Partial" means for config files, build files, workflows and secrets, and that other languages show as ⚪ Unchecked, never as clean.

## 0.9.2 - SS-116

A new README opening. Nothing in the plugin itself changed.

- **Outcome-first tagline.** The README now opens with "Catch problems before your teammates do." and "Three reviewers. One diff. One actionable report.", then says the tool is a pre-pull-request review for Claude Code covering bugs, quality and security.
- **Trust strip.** A one-line summary under the badges (no third-party code, no network from the scripts, auto-fix off by default) links to the "Built to be trusted" section. The trust claims themselves are unchanged.
- **Shorter hero.** The long "Supported languages" paragraph moved, word for word, into a new "What it checks" section further down. The top of the README keeps one line that links to it.

## 0.9.1 - SS-122

A guide for contributors and issue templates. Nothing in the plugin itself changed.

- **CONTRIBUTING.md.** The trust rules a change has to keep (no third-party code, no network, read-only git, writes in `.swag-scan/`), how to run the tests and keep the generated agent files in sync, branch and commit naming, the version and changelog rule, and step-by-step instructions for adding a scanner rule to any of the three tools.
- **Issue templates.** Three forms: **False positive or missed finding** (asks for the reviewer, rule ID, language, the smallest diff and what you expected), **Bug report** (asks for `swag-scan doctor` output and your environment) and **Feature request**.

## 0.9.0 - SS-109

User experience improvements, mostly for a first run in a new repository.

- **The branch to compare against is found for you.** `targetBranch` now defaults to `auto`: Swag Scan tries `origin/HEAD`, `develop`, `test`, `main` and `master` and picks the closest one your branch grew from. Repositories on `master`, or with only `origin/main`, no longer stop with "Not a valid object name main". A branch you saved earlier, such as `main`, keeps working, and `main` also matches `origin/main` when there is no local `main`.
- **A missing branch is explained.** If the branch you named does not exist, the run stops before it spends anything, lists the branches it found, suggests one, and says how to change it.
- **One repository can use a different branch.** `/swag-scan:config` asks whether a branch is for every repository or this one only, and `swag-scan config set targetBranch <branch> --this-repo` (and `get`, `unset`) does the same from a shell.
- **No setup needed for a first run.** `/swag-scan:run` works with no config and uses the defaults, and the summary says so. `/swag-scan:config` is now for choosing your own.
- **`.swag-scan/` is ignored for you.** The first run adds it to your clone's own `.git/info/exclude` (local only, never committed) and tells you. This is the one write outside `.swag-scan/`, and it is listed in `docs/TRANSPARENCY.md`.
- **Clearer cost.** The summary no longer says "0 model tokens" in its header, which only ever covered the script step. A "Next:" line names which reviewers will start (and use model tokens) and which are skipped. The README has a "What a run costs" section.
- **Unsupported languages, up front.** If none of the changed files is in TypeScript, JavaScript, Python or C#, the summary's second line says so. The README and reference now say plainly that a Dockerfile, Terraform, YAML, JSON and `appsettings.json` are not reviewed for bugs or configuration problems.
- **Plain errors.** A step that fails unexpectedly gives one sentence and a next step instead of a script path and a raw git message.
- **Checks before a run, and `swag-scan doctor`.** A run stops with a clear message if Node is older than 22 or git is missing. `swag-scan doctor` checks Node, git, the repository, the branch, the ticket folder and the ignore rule, and says what to do about anything that is wrong.
- **Docs that agree.** The report location, the ignore advice, the Code Sweeper auto-fix default (off under Swag Scan) and the size gate (it does not ask during `swag-scan run`) now say the same thing everywhere.
- **README.** A no-ticket run is the first quick-start path, tickets are described as Jira XML only with short export steps, and there is a sample report.
- **Not in this release.** Running in CI or headless (a `claude -p` recipe, exit codes, SARIF) is its own ticket.

## 0.8.0 - SS-105

Styling and phrasing improvements to the live view and the final report.

- **Live Feed.** The dashboard's timeline is now titled "Live Feed" (it was "What the crew has said").
- **No more "0 model tokens" in the report.** The report's header line shows the commit and ticket only. The script pass uses no model tokens, but the line read as if the whole review had used none.
- **Re-runs start from a blank dashboard.** When an earlier run had finished, the new tab used to show its old stats as complete for a few seconds. The live view now starts on "Waiting for a scan" and stays there until the new run begins.
- **Supported languages in the README.** TypeScript, JavaScript, Python and C# are listed near the top.
- **Severity colors step up.** 🟡 Cleanup / minor, 🟠 Feature gap / design issue, 🔴 Critical. ✅ is no longer used for minor items. ⚪ Unchecked is unchanged.
- **Rules applied.** In "Who looked at what" each result now ends with how many rules that agent applied to the languages in your change, such as "17 rules applied". Bug Hunter and Code Sweeper rules are now listed in `skills/review-tools-common/rule-catalog.mjs`, and a test fails if that list and the scripts disagree.

## 0.7.0 - SS-104 (part 3: supply chain, secrets, access control, error handling)

The Security Auditor now looks beyond application code: build files, dependencies, committed secrets and the way errors are handled.

- **Supply chain and CI/CD (`SUP-601` to `SUP-607`).** `pull_request_target` workflows that check out the pull request, untrusted event text inside `run:` steps, actions not pinned to a commit, `permissions: write-all`, new install-time scripts, new dependencies in `package.json`, `requirements*.txt`, `pyproject.toml` and `.csproj` files (as "review this" leads), and `.pth` files or `setup.py` code that runs at install time. Swag Scan cannot check dependencies against advisories because it makes no network calls.
- **Secrets (`SEC-601` to `SEC-603`).** Well-known provider keys (Anthropic, OpenAI, GitHub, AWS, Slack, Stripe, Hugging Face, Google, private keys) in any file, literal values in committed `.env` files, and literal credentials in MCP config files. The value is always redacted in the report.
- **Access control and error handling.** New routes with no authentication marker (`ACC-601`), errors that are caught and thrown away (`ERR-601`), and auth handlers that fail open (`ERR-602`) for TypeScript, JavaScript and Python.
- **More Python.** XXE parser settings (`PY-612`), `asyncio.create_subprocess_shell`, Django `.extra` and `RawSQL`, `ALLOWED_HOSTS = ['*']`, zip slip, `tempfile.mktemp`, and `torch.load` is quiet when `weights_only=True`.
- **Coverage.** The rule-family line now counts a fifteenth family, "Supply chain and CI/CD".
- **Instructions.** The Security Auditor instructions gained supply chain and error-handling checklists and list every new rule ID.

## 0.6.0 - SS-104 (part 2: TypeScript, JavaScript and Python rules)

The Security Auditor now checks much more of what a TypeScript, JavaScript or Python web change can get wrong. Supply chain, CI and secrets rules follow in a later release.

- **TypeScript and JavaScript (`TS-601` to `TS-610`).** TLS verification off, `innerHTML` and other HTML sinks, `new Function` and string timers, JWT checks switched off, insecure cookies and wide-open CORS, file paths and URLs built from request input, weak hashes and `createCipher`, prototype pollution and mass assignment, and NoSQL injection.
- **Python (`PY-601` to `PY-611`).** `eval`, `shell=True` and `os.system` with built values, SQL built by formatting, template injection, debug mode, path traversal and SSRF, `assert` used for authorization and JWT or CSRF checks switched off, mass assignment, `yaml.load` and `pickle`, weak hashing and randomness, and TLS verification off.
- **Calls over several lines.** These rules read a call as a whole, so an argument on its own line is still checked.
- **Model-pass checklists.** The Security Auditor instructions now include a TypeScript checklist and a longer Python checklist for the cases the scanner cannot see.

## 0.5.0 - SS-104 (part 1: C# rules)

The Security Auditor now checks much more of what a C# web change can get wrong. The TypeScript, Python, supply chain and secrets rules follow in later releases.

- **Entity Framework raw SQL (`CS-601`).** `FromSqlRaw`, `ExecuteSqlRaw` and `SqlQueryRaw` built with interpolation, concatenation or `string.Format` are reported. `FromSqlInterpolated` and parameterised calls are not.
- **Endpoints with no authorization marker (`CS-610`).** A new `[HttpGet]` / `[HttpPost]` ... action, or a minimal API `MapGet` / `MapPost` ..., with no `[Authorize]`, `[AllowAnonymous]`, `RequireAuthorization` or authorized base class nearby is reported as a lower-confidence lead.
- **Id lists with no owner check (`DATA-502`).** A LINQ filter such as `.Where(r => guids.Contains(r.ReportGuid))` with no user or tenant predicate is now reported, not only SQL strings. `UserId` and `OwnerId` count as owner predicates.
- **More C# rules.** `Html.Raw` on data (`CS-602`), XXE (`CS-603`), MD5, SHA-1, DES, RC2 and TripleDES (`CS-604`), token validation switched off (`CS-605`), any origin with credentials in CORS (`CS-606`), `[IgnoreAntiforgeryToken]` (`CS-607`), `Path.Combine` with request input (`CS-608`), and a fixed `machineKey` or `enableViewStateMac="false"` in `web.config` (`CS-609`).
- **Existing rules widened.** `CRIT-108` also covers `NetDataContractSerializer`, `LosFormatter`, `SoapFormatter` and `ObjectStateFormatter`. `CRIT-109` covers `TypeNameHandling.Auto`, `Objects` and `Arrays`. `CRIT-111` covers `ServerCertificateCustomValidationCallback` and `DangerousAcceptAnyServerCertificateValidator`. `CRIT-301` catches empty and console-only `catch` blocks that span several lines. `ARCH-404` flags a catch in an authentication or authorization handler that carries on.
- **A C# checklist for the model pass.** The Security Auditor's instructions now list what to check on every new or changed C# endpoint and query, so a scan with 0 leads on a risky endpoint is not read as safe.
- **The report says how many rules found something.** The coverage line now reads, for example, "C# (7 files): 14 of 14 families, 2 of 37 rules found something".
- **Fixed:** a C# class that held a string with `{placeholders}` and a SQL word was reported as one lower-confidence "SQL built from pieces" lead on the line where the class starts. C# SQL is now judged line by line only.
- `web.config` is now counted as data, so it no longer shows up as an unchecked language.

## 0.4.0 - SS-103 (part 2 of 2)

Security Auditor rules for code that talks to a database or an AI model.

- **Database writes in read-only code (`DATA-501`, High Risk).** Inside the paths you list in `scan.readOnlyPaths`, any `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `TRUNCATE`, `DROP` or `ALTER`, an `EXEC` or `CALL` of a procedure that is not in `scan.dataAccess.allowedProcedures`, a `.commit(` or other non-query call, and a write method on a SQL helper class is reported. `.execute(` is reported unless its SQL is a visible `SELECT`. SQL built from several pieces is joined before it is checked.
- **Tenant scoping (`DATA-502`).** SQL that filters by a caller-supplied `...Guid IN %s` list with no user or tenant predicate (names in `scan.dataAccess.tenantPredicates`) is reported as a lower-confidence lead.
- **Database grants (`ARCH-403`).** Terraform, YAML, JSON, SQL and similar config that gives an analysis service write access to a database is now reported.
- **Model output (`LLM-501`, High Risk).** Output from a model call (names in `scan.llm.modelCallWrappers`, plus streamed text) that flows into a SQL call, a process, `eval`, a file path, an S3 key, a URL or PDF generation is reported. Anything shaped like text-to-SQL is High Risk.
- **Tools and agency (`LLM-502`).** Any `toolConfig`, `tools`, function calling or agent setup on a model call is reported, with the tool names it can see and the database-facing ones, which must be read-only.
- **Untrusted text in prompts (`LLM-503`).** Document or user text placed in the system message, or placed before the instructions with no delimiter.
- **Process execution in tool handlers (`LLM-504`).** `exec`, `spawn`, `subprocess` or `Process.Start` inside an MCP tool or LLM tool handler.
- **Guardrail text (`REG-401`).** In prompt files (named like `*prompt*`, or listed in `scan.llm.promptFilePatterns`, or recognised by a prompt constant inside), a removed line containing "never", "do not" or "only" is now Suspicious.
- **Quieter `CRIT-303`.** It now looks at what is logged, not at words in the message text. It fires for arguments named like request, body, payload, user, password, token or secret, and not for a caught exception.
- **Hygiene.** `HYG-501` flags a `main_*.py` entry point in a deployable folder that bypasses authentication. `HYG-502` flags personal absolute paths (such as `/Users/name/...`) in committed config.
- Candidates from the new rules carry a `severity` hint (`high` or `suspicious`). Rules that depend on context default to lower confidence.
- The scanner accepts `--config <file>` to read a different config.
- The Security Auditor instructions now include a cost and denial-of-service checklist and sections for LLM data access, tools and untrusted prompt content.

## 0.3.0 - SS-103 (part 1 of 2)

Security Auditor scanner fixes. The new data-access and AI-model rules follow in 0.4.0.

- Fixed `CRIT-105`: ordinary `.exec(` calls such as `/(\d+)/.exec(s)` or `cursor.exec(sql)` are no longer reported as dynamic code evaluation. Bare `eval(` and `exec(`, `window.eval(` and `child_process.exec(` are still reported.
- Fixed `CRIT-104`: `shell=True` is now caught when the call has nested brackets, such as `subprocess.run(shlex.split(cmd), shell=True)`, and when the call is written over several lines.
- Fixed `CRIT-201`: key names with a prefix or suffix, such as `SECRET_KEY`, `API_SECRET`, `DB_PASSWORD` and `client_secret`, are now caught. Values stay hidden in the report.
- `.mjs`, `.cjs`, `.mts` and `.cts` files are now read as JavaScript or TypeScript, and `.cshtml` and `.razor` files as C#, so the rules for those languages run on them.
- `CRIT-202` no longer reports the bare word `id`, so ordinary random numbers are not flagged. C# `new Random(` is now treated as predictable.
- The scanner now reads the surrounding source of TypeScript and JavaScript files, not only Python and C#, and joins string pieces and multi-line statements before matching. A SQL statement built over several lines (`CRIT-101`) is now reported as one lower-confidence lead.
- The scan coverage now lists which rule families ran for each language, and which have no rules, so "no candidates" is not read as "safe".
- New setting `scan.readOnlyPaths` (a list of globs, empty by default) in the Security Auditor `config.json`. The scanner reads it and reports which changed files match. The rules that act on it arrive in the next release.

## 0.2.0 - SS-102

- Removed the acceptance-criteria check. The report no longer has an "Acceptance criteria" table, no status is read from your ticket, and findings no longer link to criteria. Anything labeled Acceptance Criteria in your Jira export is now only extra context, so the reviewers understand what the ticket is for and can explain why a change looks wrong.
- A `Status` column or checked box in a ticket file is ignored.
- If a scan finds no changes, you now get a clear message: check the branch you have checked out, and confirm the target branch in your config. This also covers a branch that has the same name as the target branch.
- Confirmed that Swag Scan scans whatever branch is checked out, whatever it is called, and works the same for repositories on GitHub, Bitbucket or anywhere else. Tests now cover both.

## 0.1.0 - SS-101

First versioned release.

- Added `/swag-scan:config`: five quick questions that save `ticketSourcePath`, `targetBranch`, `liveDashboard`, `autoFix` and `maxFileLines` in `~/.swag-scan/settings.json`.
- Renamed `/swag-scan:swag-scan` to `/swag-scan:run`. Type `/swag-scan:run your_ticket_Id`: the base branch, ticket folder and live view come from the config, and `--no-live` is gone.
- `/swag-scan:run` asks you to run `/swag-scan:config` first when no config exists.
- The Inspector's auto-fix is now off by default, and `maxFileLines` defaults to 1000.
