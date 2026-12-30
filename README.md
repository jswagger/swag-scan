<p align="center">
  <img src="assets/banner/swag-scan-banner.png" alt="Swag Scan: pre-PR review for coding agents. Scripts scan your branch diff first, then the Analyst, Inspector and Security Guard review only what matters." width="900">
</p>

# Swag Scan

**Catch problems before your teammates do.**

Three reviewers. One diff. One actionable report.

A pre-pull-request review for [Claude Code](https://claude.com/claude-code) that checks your change for bugs, quality problems and security issues. The reviewers read your branch, only your change and never the whole repo, and hand back one short report of what needs your decision.

[![Tests](https://github.com/jswagger/swag-scan/actions/workflows/test.yml/badge.svg)](https://github.com/jswagger/swag-scan/actions/workflows/test.yml)
![Status: beta](https://img.shields.io/badge/status-beta-orange)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)
![Node 22 | 24](https://img.shields.io/badge/node-22%20%7C%2024-339933)
![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)

No third-party code · No network from the scripts · Auto-fix off by default → [Built to be trusted](#built-to-be-trusted)

> **Beta.** Swag Scan is still being tested on real projects and is not at 1.0. Expect rough edges, and expect behavior to change between updates. Findings are leads for a human to judge, not verdicts, and the report never says your code is "clean". [Open an issue](https://github.com/jswagger/swag-scan/issues) if something looks wrong.

TypeScript, JavaScript, Python, C#, Swift → [see what it checks](#what-it-checks)

## See it work

<p align="center">
  <img src="assets/dashboard/live-view.png" alt="The Swag Scan live view: five steps, file counts, each reviewer's latest line and a Live Feed timeline" width="800">
</p>

While a scan runs, a page opens in your browser showing the five steps, the counts, each reviewer's latest line and a newest-first timeline. Scripts build it from a local event log, so it costs no model tokens. *The image is an illustrative mock-up with sample data; it also shows a Test Runner tool that is still on the roadmap.*

When the scan finishes you get one decisions-first report:

- what needs your decision (🔴 Critical, 🟠 Feature gap or design issue, 🟡 Cleanup),
- what was fixed,
- who looked at what (with how many rules each reviewer applied), and the language coverage.

<details>
<summary><b>Sample report</b> (shortened, from a small demo change)</summary>

> **Swag Scan report: feature/PROJ-123 vs main**
>
> commit `a20d110` · no ticket
>
> **2 items need your decision** (2 critical, 0 design, 0 minor).
>
> **Next:** Start with AN-1: Input check and error handling removed.
>
> | # | Severity | Item |
> | --- | --- | --- |
> | AN-1 | 🔴 Critical | **Input check and error handling removed** · `src/users.js:1` · `REMOVED_GUARD` |
> | SG-1 | 🔴 Critical | **SQL built by string concatenation** · `src/users.js:4` · `SEC-101` |
>
> | Agent | Result |
> | --- | --- |
> | Analyst | Reviewed: 1 finding (1 critical, 0 design, 0 minor) from 4 leads. 10 rules applied. |
> | Inspector | No leads, so no model review. This is not a check that the code is sound. 11 rules applied. |
> | Security Guard | Reviewed: 1 finding (1 critical, 0 design, 0 minor) from 1 lead. 46 rules applied. |
>
> **SG-1 🔴 SQL built by string concatenation** · `src/users.js:4` · `SEC-101`
>
> **Evidence:** An id of "1 OR 1=1" returns every row in the users table.
>
> **Recommendation:** Pass id as a bound parameter, as the previous version did.

This is the report format, made by the report script from a demo repository. The findings in it were written by hand for the example, so it shows what a report looks like and not what Swag Scan will find in your code.

</details>

## The crew

<p align="center">
  <img src="assets/agents/crew_cards.png" alt="The Swag Scan crew, introducing the Analyst, Inspector and Security Guard" width="900">
</p>

| Reviewer | Asks | Built on | Can edit files? |
| --- | --- | --- | --- |
| **Analyst** | Does it work, and did it break anything? | Bug Hunter | No |
| **Inspector** | Was it built properly, with no loose ends, and do its tests earn their place? | Code Sweeper and Test Tailor | Only with auto-fix on, and never a test |
| **Security Guard** | Is it safe to ship? | Security Auditor | No |

## What it checks

Each reviewer reads only the files it can judge. This is what each one covers today: ✅ covered, ⚠️ partly covered, ❌ not covered.

| What changed | Analyst | Inspector | Security Guard |
| --- | --- | --- | --- |
| TypeScript | ✅ | ✅ | ✅ |
| JavaScript | ✅ | ✅ | ✅ |
| Python | ✅ | ✅ | ✅ |
| C# (`.cs`, `.cshtml`, `.razor`) | ⚠️ | ✅ | ✅ |
| Swift (`.swift`) | ✅ | ✅ | ✅ |
| Tests in TypeScript, JavaScript and Python | ⚠️ | ✅ | ⚠️ |
| Tests in C# and Swift | ⚠️ | ⚠️ | ⚠️ |
| Other languages (Go, Java, Ruby, SQL files and more) | ❌ | ❌ | ⚠️ Secrets only |
| Config and infrastructure files (Dockerfile, Terraform, YAML, JSON, `appsettings.json`) | ❌ | ❌ | ⚠️ |
| Build and dependency files (`package.json`, `requirements*.txt`, `pyproject.toml`, `.csproj`) | ❌ | ❌ | ⚠️ |
| GitHub workflows, `.env` files and MCP config | ❌ | ❌ | ⚠️ |
| Secrets in any changed file | ❌ | ❌ | ✅ |

**Deleted and moved files.** When your branch deletes or moves away a source or config file, the Analyst searches the rest of the project for its path and its name (`proxySetup`, `src/proxySetup.ts`) and reports each place that still mentions it, up to 10 per file. A generic name such as `index`, `main`, `utils` or `types` only counts when it looks like a path (`./index`). It does not find indirect references: a config key such as `paths.proxySetup`, or a dynamic import built from a variable. The Analyst's coverage line says how many deleted files were checked, so silence is never read as "not looked at".

Swag Scan flags potential issues in your changes. It doesn't certify code as safe; findings need human judgment.

- **Tests.** The Analyst flags removed assertions and disabled tests. The Inspector's Test Tailor judges whether tests earn their place in TypeScript, JavaScript and Python (`jest`, `vitest`, `mocha`, `node:test`, `pytest`, `unittest`); it does not judge C# tests yet, so those only get the Code Sweeper's checks. The Security Guard scans test files too, but marks what it finds there as lower confidence.
- **Other languages are never reported as clean.** Files in a language Swag Scan doesn't read are listed as ⚪ Unchecked in the report. If none of your changed files is in a supported language, the summary says so on its second line.
- **Config and infrastructure files.** The Security Guard looks for wildcard or admin permissions, fail-open checks, services open to every address, public storage, privileged containers, encryption turned off, and password-like values. It does not review them for bugs or configuration mistakes beyond that. JSON and YAML, and Apple project files such as `Info.plist` and `.xcconfig`, are counted as data in the report's coverage line, not as ⚪ Unchecked, so this table is where to see that they are not reviewed for bugs.
- **Build and dependency files.** The Security Guard flags new dependencies and install-time scripts. It makes no network calls, so it does not look up known advisories.
- **Workflows, `.env` and MCP config.** For workflows it looks for risky triggers, untrusted input in `run:` steps, unpinned actions and broad write permissions. It also reads `.env` files and MCP config for secrets.
- **Secrets.** Any changed file is scanned for well-known secret formats, password-like values and JWT-shaped login tokens (such as a test login's saved state in a JSON file), and the values are redacted in the report. Untracked files are scanned too, so a token file that was never committed is still reported.
- **C#.** The Analyst's script rules read `.cs` files, not Razor views (`.cshtml`, `.razor`). The Security Guard reads all three.
- **Swift.** The Analyst reads removed guards (`guard let`, `if let`, `?.`, `??`), `do`/`catch`, `defer`, `await`, changed `func` contracts (including `throws`) and removed or disabled XCTest and Swift Testing checks, and its checklist covers concurrency, retain cycles, SwiftUI and `Codable` changes. The Inspector adds new `!`, `try!` and `as!`, empty `catch` blocks, long functions and a long SwiftUI `body`, leftover `print` calls and commented-out code. The Security Guard adds Swift rules for secrets in `UserDefaults` and logs, certificate checks that trust every server, App Transport Security switched off in `Info.plist`, `NSKeyedUnarchiver` without secure coding, SQL and `NSPredicate` built from strings, web views fed from strings, weak hashes and ciphers, and a biometric prompt used as the only gate. It also reads `.xcconfig` and `.plist` files for secrets (a Firebase `GoogleService-Info.plist` is not treated as a leak) and `Package.swift`, `Podfile` and `project.pbxproj` for new or unpinned dependencies and run-script build phases. Objective-C (`.m`) files are listed as ⚪ Unchecked.

## Built to be trusted

- **No third-party code.** No `package.json`. Every import is a Node built-in, and the tests run on Node 22 and 24 with nothing installed.
- **No network from the scripts.** No `fetch`, no `http`, no URLs, no telemetry. The live view is one self-contained page that re-reads a local file.
- **Two things happen on their own, and both are switchable.** The live view opens one local page in your browser when a scan starts (on by default: `liveDashboard`). Two async hooks (`hooks/events.mjs`) write short progress lines only while a Swag Scan run is active. Both are listed in [docs/TRANSPARENCY.md](docs/TRANSPARENCY.md).
- **A short, fixed list of commands.** Read-only `git` (`diff`, `merge-base`, `rev-parse`, `ls-files`, `grep`, `for-each-ref`, `check-ignore`) run without a shell, plus the plugin's own scripts. Nothing commits, checks out, fetches or pushes.
- **Writes stay in `.swag-scan/`, with one exception.** The first run adds `.swag-scan/` to your clone's own `.git/info/exclude` (local only, never committed) so the folder stays out of `git status`, and says so. It changes no files in your working tree. Only the Inspector can edit source, and only with auto-fix on.
- **The reviewers are on a leash.** A default-deny hook limits what they can run in Bash to the Swag Scan scripts, read-only git and read-only file commands.
- **Honest about the model.** The scripts send nothing anywhere. The reviewers are Claude Code subagents, so what they read is seen by the model your Claude Code session already uses.

Every command, read and write is listed in **[docs/TRANSPARENCY.md](docs/TRANSPARENCY.md)**, with a few one-line commands to check the claims yourself.

## Install and first run

You need [Claude Code](https://claude.com/claude-code), Node 22 or 24, and git. There are no other dependencies.

**1. Add the marketplace.**

```
/plugin marketplace add jswagger/swag-scan
```

**2. Install the plugin.** Claude Code opens the plugin panel and asks for a scope. **Install for you** works in every repository.

```
/plugin install swag-scan@swag-scan
```

**3. Restart Claude Code,** so the plugin loads.

```
/exit
```

**4. Go to the repository you want reviewed and start Claude Code there.** Check out the branch you want reviewed (committed, and ahead of the branch it will merge into), `cd` into the repository, run `claude`, and then run:

```
/swag-scan:run
```

No setup needed. Swag Scan picks sensible defaults, and [`/swag-scan:config`](#change-the-defaults) is only for changing them later.

**What you should see.** The terminal shows the scan summary, with a "Next:" line that names who reviews and who is skipped, and the live view opens in your browser. Then the reviewers run, and the report is saved to `.swag-scan/reports/<commit>/` as `report.md` and `report.html`.

That is all the setup there is. With no config saved, Swag Scan uses the defaults: it detects the branch to compare against (`origin/HEAD`, `develop`, `main` or `master`, whichever exists), opens the live view and leaves auto-fix off, and the summary says so. A ticket is optional, so a run with no ticket is a normal run.

Scripts scan first (no model, no edits). The Analyst, Inspector and Security Guard then review in parallel, for the ones that have leads. A reviewer with no leads is skipped, and the report says "no leads", never "clean". The exception is a change that always gets a review, such as a new endpoint, an authorization change or a query on one user's data: the Analyst or the Security Guard starts even with 0 leads, and the report says why. Reports are saved to `.swag-scan/reports/<commit>/` as `report.md` and `report.html`. You can also ask for one reviewer by name, for example `@agent-swag-scan:security-guard`.

### If something is wrong

`swag-scan doctor` checks Node (22 or 24), git, the repository, the branch to compare against, the ticket folder and whether `.swag-scan/` is ignored, and tells you the next step for anything that is not right. Errors from a run say what to do in a sentence, and a run stops before it starts if Node or git is missing.

**If Claude Code's sandbox is on.** The sandbox lets commands write only inside your project and the temp folder. That does not affect `/swag-scan:run`, which writes only to `.swag-scan/` in your repository and works with no saved settings. Two things can be blocked:

- **`/swag-scan:config` cannot save.** It writes `~/.swag-scan/settings.json`, outside your project. The error names the path and gives two ways out: allow writes to `~/.swag-scan` (the `sandbox.filesystem.allowWrite` setting in Claude Code), or point `SWAG_SCAN_SETTINGS` at a file inside your project.
- **The live view page does not open.** The page is `.swag-scan/dashboard.html` in your repository, and its path is always printed, so you can open it yourself. If your sandbox blocks the command that opens a browser (`open` on macOS, `xdg-open` on Linux), allow it with Claude Code's `excludedCommands` sandbox setting (for example `"open *"`), or turn the live view off with `swag-scan config set liveDashboard false`. On a real macOS run without the sandbox the page opened normally.

### Update

The plugin is versioned (see [CHANGELOG.md](CHANGELOG.md); below 1.0 while in beta) and each merged pull request raises the version, so `/plugin marketplace update swag-scan` (or the plugin manager's update) picks up the latest fixes.

### Uninstall

```
/plugin uninstall swag-scan@swag-scan
```

In a session this opens the plugin panel to confirm. From a shell, the same thing is `claude plugin uninstall swag-scan@swag-scan`. To remove the marketplace too, run `/plugin marketplace remove swag-scan`.

Swag Scan leaves a few things of its own behind. Delete them if you want a clean slate:

- **`~/.swag-scan/`** in your home folder. It holds your saved config (`settings.json`), and exists only if you ran `/swag-scan:config`.
- **`.swag-scan/`** in each repository you reviewed. It holds the reports, stored reviews and the live view.
- **The `.swag-scan/` line in that repository's `.git/info/exclude`.** The first run added it so the folder stays out of `git status`, unless git already ignored the folder. The file is local to your clone and never committed.

### Run with a ticket

Add its ID, and the ticket's title, description and acceptance criteria are read as context for what the change is meant to do:

```
/swag-scan:run ID-123
```

Tickets are Jira XML exports only for now (no Word, Excel, CSV or other trackers). To get one, open the ticket in Jira, choose **Export**, then **Export XML**, save it as `ID-123.xml` in a folder, and give Swag Scan that folder in `/swag-scan:config`. For a ticket that spans several repositories, criteria that name another repository are listed as "Other repo, not scanned" and no finding is linked to them. See [Ticket files](docs/REFERENCE.md#ticket-files).

Optional extras after the ticket ID: `--agents analyst,security-guard` runs only some of the crew, and `--fresh` ignores earlier results for this commit and reviews again.

### Fewer permission prompts

Claude Code asks before it runs a command it has not seen. To skip those questions for Swag Scan's own command, add one rule to the `permissions.allow` list in a Claude Code settings file:

```json
{ "permissions": { "allow": ["Bash(swag-scan *)"] } }
```

Put it in `.claude/settings.local.json` in the repository (just you), `.claude/settings.json` (shared with the project) or `~/.claude/settings.json` (every project). You can also add it with `/permissions` in Claude Code, and `swag-scan doctor` shows the same tip. Swag Scan never writes your settings itself.

The rule matches every `swag-scan` command, including `swag-scan config set`, which changes Swag Scan's own settings file. What will still ask: with auto-fix on, the Inspector's edits to your source files, and any other command or file Claude Code has not seen before. The agents save their findings with `swag-scan save-findings` and no longer read files from the plugin folder.

### Change the defaults

```
/swag-scan:config
```

It asks a few quick questions and saves the answers in `~/.swag-scan/settings.json`, so they apply to every repository:

- `ticketSourcePath`: the folder with your Jira XML exports. `ID-123` is read from `ID-123.xml` there.
- `targetBranch` (default `auto`): the branch your changes are compared against. `auto` picks the first of `origin/HEAD`, `develop`, `test`, `main` and `master` that your branch grew from. Name a branch to fix it. If that branch does not exist, the run stops and lists the branches it found and which one it would suggest.
- `liveDashboard` (default on): open the live view while a scan runs. See [Live view](docs/REFERENCE.md#live-view-dashboard).
- `autoFix` (default off): let the Inspector fix clear, low-risk cleanup items.
- `maxFileLines` (default `1000`): the Code Sweeper flags a changed file that is longer than this.

One repository can use a different branch: `/swag-scan:config` asks whether a branch is for every repository or this one only, and `swag-scan config set targetBranch <branch> --this-repo` does the same from a shell.

## What a run costs

- **The scripts** (the first pass) use no model tokens. In our tests they take a second or two for a change of a few dozen files (35 files took about 1.2 seconds on a small cloud machine). They never edit anything.
- **The reviewers** are Claude Code subagents, so they use model tokens from your own Claude Code session, and take as long as a subagent takes. Only a reviewer with leads, or with a change that always gets a review (a new endpoint, an authorization change, a query on user-scoped data), starts, and each reads just those and the code around them, never the whole repository. A change with no leads and no such trigger uses no model tokens at all.
- **Before the reviewers start**, the summary has a "Next:" line that names who will review and who is skipped. The "model tokens" figure that used to appear in the header only ever covered the script pass, so it is gone.
- Swag Scan never sees the reviewers' token counts, so it does not report them. Claude Code's own usage display shows what the session used.

## First run in a new repository

1. **Start Claude inside the repository you are reviewing** (`cd` first). The reviewers read `.swag-scan/run/summary.json` relative to where the session started, and their writes are limited to `.swag-scan/` there. Reviewing a second repository means a second session started in it.
2. **Check the branch it compared against.** The summary's first line names it, and says "(auto-detected)" when `targetBranch` is `auto`. It should be the branch this one will merge into, which is not always `main`. Compare `git diff --stat <base>...HEAD` with what you expect. Swag Scan warns when another base makes the change much smaller, but only you know the real target. Change it any time with `/swag-scan:config`.
3. **Nothing to do about `git status`.** The first run adds `.swag-scan/` to `.git/info/exclude` for you (local to your clone, nothing to commit) and tells you it did. If your `.gitignore` already ignores the folder, it leaves things alone.
4. **Look at the scan summary before the reviewers run.** It shows how many files came from the branch diff and how many are untracked. Untracked, non-ignored text files are scanned, so a local folder of data files can swamp the real change. If you see a warning, add that folder to `.git/info/exclude` and run again.

## More

| | |
| --- | --- |
| [docs/TRANSPARENCY.md](docs/TRANSPARENCY.md) | Every command, read and write, and how to verify them |
| [docs/REFERENCE.md](docs/REFERENCE.md) | Findings format, event log, rules, settings, ticket files, model roles, tests |
| [Windows and the VS Code extension](docs/REFERENCE.md#windows-and-the-vs-code-extension) | Finding `claude` when it is not on your PATH |
| [GitHub Copilot (experimental)](docs/REFERENCE.md#github-copilot-experimental-not-part-of-the-plugin) | The three skills only; the crew, report and live view are Claude Code only for now |

## Feedback

Swag Scan is in beta, so real-world reports are the most useful thing you can send: what you ran, what it found, what it got wrong, and any error text. [Open an issue](https://github.com/jswagger/swag-scan/issues).

## License

MIT
