# t3-pstack setup guide

Setup, upgrade, model-sheet, and recovery reference for `t3-pstack` on [T3 Code](https://github.com/pingdotgg/t3code). For the quick start, see [README.md](../README.md).

## Provider settings

Open **Settings > Providers** in T3 Code and paste the installer's printed settings into every provider instance you use. That includes built-in defaults (`claudeAgent`, `codex`, `antigravity`, `opencode`), custom instances, and instances turned on per project (`projectSettingsOverrides`). OpenCode and Kiro start off by default.

The installer reads `${T3CODE_HOME:-~/.t3}/userdata/settings.json` and never writes to it. Below, `D` means the absolute path to `~/.local/share/t3-pstack`. Paste exact absolute paths instead of `~`: T3 passes environment variables literally, and Kiro ignores relative paths or paths containing your home folder.

Turn **Sensitive** off for these non-secret paths and launch variables, and keep credentials sensitive. T3 hides Sensitive values from `settings.json`, causing `unchecked (secret)` in `doctor`. If a path is already saved as Sensitive, re-enter it first so the toggle appears, then turn it off.

Keep these variables inside T3 Code. Putting them in your shell or project files loads `t3-pstack` outside T3 and fails `doctor`.

- **Claude Code (`claudeAgent`):** Set `CLAUDE_CODE_PLUGIN_DIRS=D/plugin` in **Environment** with Sensitive off. Append to existing lists with `:` on macOS/Linux or `;` on Windows. One copy serves every Claude account on this machine.
- **Codex (`codex`):** Append `-c plugins.t3-pstack@t3-pstack.enabled=true` to **Launch arguments**. If the instance sets a nonempty `T3CODE_CODEX_LAUNCH_ARGS`, append the flag there instead with Sensitive off (it overrides Launch arguments). Use an existing Codex install (`setupMode` cannot be `managed`), because T3's managed Codex replaces launch arguments and cannot load `t3-pstack`. Direct Codex launches can still show a disabled `t3-pstack@t3-pstack` row; that is normal.
- **Antigravity (`antigravity`):** Nothing to configure. T3 gives each instance a private profile at `${T3CODE_HOME:-~/.t3}/userdata/providers/antigravity/<sha256-of-instance-id>`. Requires Antigravity 1.5 or later (1.4.x ACP runtimes do not load plugins or hooks). Do not enable `t3-pstack` globally in `~/.gemini/config/config.json`.
- **OpenCode 1 or 2 (`opencode`):** Off by default. Leave `serverUrl` blank so T3 starts its own server; with an external `serverUrl`, T3 attaches no MCP tools and the installer cannot check discovery. Set `OPENCODE_CONFIG=D/opencode.json` in **Environment** with Sensitive off. If you already set `OPENCODE_CONFIG`, move shared settings into your base config first, and avoid static plugin entries in `OPENCODE_CONFIG_CONTENT`. See [OpenCode current setup](OPENCODE.md#current-setup).
- **Kiro (`kiro`):** Off by default. Set `KIRO_HOME=D/kiro/<instance-id>` in **Environment** with Sensitive off, using the exact printed path (IDs with characters outside `[a-zA-Z0-9_-]` use the SHA-256 hex digest). Keep it separate from `~/.kiro`, shell `KIRO_HOME`, and symlinks into shared folders. No credentials are copied, so you may need to sign in again. Kiro's hook needs `sh`.

After saving, run `update` from your home folder so Kiro populates its folder and the installer checks every instance:

```shell
npx -y github:chhoumann/t3-pstack update
```

Run `doctor`, restart provider servers, and open a fresh T3 Code thread.

## Upgrading

Upgrading from 2.x to 3.0.0 switches `t3-pstack` from global installs to T3-only launches:

1. Run `npx -y github:chhoumann/t3-pstack update` from your home folder. Older global loaders are removed immediately and Codex standalone discovery turns off, so new T3 threads will not load `t3-pstack` until step 2 is done.
2. Paste the printed settings into each T3 provider instance you use (see [Provider settings](#provider-settings)), with Sensitive off only for non-secret paths.
3. Run `npx -y github:chhoumann/t3-pstack update`, then verify with `npx -y github:chhoumann/t3-pstack doctor`.
4. Restart provider servers and open fresh threads. Existing histories stay intact.

What changes per provider:

- **Claude Code:** Installs one copy at `D/plugin`, removes verified user-scope registrations (`--keep-data`), and drops the verified single-plugin marketplace so auto-updates stop. Accounts, transcripts, and plugin data stay. Project or local scopes and entries in `settings.local.json` or `managed-settings.json` are left for review.
- **Codex:** Writes `plugins."t3-pstack@t3-pstack".enabled = false` in user config so direct Codex stays clean (a disabled row is normal). Pins Git marketplaces to the release tag (`v3.0.0`), checks the staged plugin and frozen hook (`tools/frozen-hooks.json`), and approves the hook via `codex app-server`. Codex 0.164+ resets hook approval whenever plugin files change, so run `update` after releases. `disable` removes the registration, cache, and verified single-plugin Git marketplace so refreshes under T3's launch arguments cannot reinstall it; local marketplaces stay, and shared or unverified Git marketplaces are flagged for review.
- **Antigravity:** Installs into each T3 profile, removes recognized global copies at `~/.gemini/config/plugins/t3-pstack`, and flags global enable overrides in `~/.gemini/config/config.json`.
- **OpenCode:** Removes the generated global loader (`plugins/t3-pstack.js`) and owned `t3-pstack` copy from OpenCode's config folder.
- **Kiro:** Removes verified skill links, `hooks/t3-pstack.json`, and the owned `t3-pstack` copy from shared homes. Separate Kiro accounts stay separate.

Missing launch settings on an enabled instance whose CLI is on `PATH` report `setup needed` and exit 1. Disabled instances and missing CLIs print warnings showing what to add later. One exception: a Claude Code or Codex home holding a `t3-pstack` cache or marketplace while its CLI is missing fails as unchecked.

Before replacing or removing an owned copy, the installer saves extra files to `t3-pstack.saved-<uuid>` and prints the path. Unrecognized folders, symlinks, modified hooks, unverified marketplaces, and plain or same-name skills in `~/.agents/skills`, `~/.gemini/config/skills`, or host `skills/` folders are never deleted automatically; move or rename them manually.

Upgrading `t3-pstack` does not upgrade [orca-pstack](https://github.com/chhoumann/orca-pstack); run each installer separately.

## Custom locations

On every run, the installer checks default homes (`~/.claude`, `~/.codex`, `${XDG_CONFIG_HOME:-~/.config}/opencode`, and `~/.kiro` if present), shell overrides (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `KIRO_HOME`, `OPENCODE_CONFIG_DIR`), instances in T3's settings, distinct Codex shadow homes, and flagged homes. It stores no path history, so repeat custom env vars and flags on every run. `standalone clean` covers only those checked homes.

- **`T3CODE_HOME`:** Use the same `T3CODE_HOME` on every run so the installer reads the same `${T3CODE_HOME:-~/.t3}/userdata/settings.json`.
- **Extra and hidden homes:** Pass `--claude-home <dir>`, `--codex-home <dir>`, or `--kiro-home <dir>` (repeatable) for extra, older, or hidden homes. If a T3 instance marks `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, or `KIRO_HOME` as Sensitive, the installer reports `provider home unchecked (secret)` until you turn Sensitive off or pass the matching flag.
- **Throwaway `HOME`:** When `HOME` (`USERPROFILE` on Windows) is not your account's own home folder, as in a test run, every command leaves folders and a model sheet outside it alone, whichever variable or T3 setting leads there. One line in the output lists them. Only the flags above include a folder.
- **Codex shadow homes:** T3's auth overlay symlinks `config.toml`, `plugins`, and `skills` to the shared home. If a shadow home links only one of `config.toml` or `plugins`, `doctor` reports a partial shadow to fix before updating.
- **Forks and `--source`:** Running `npx -y github:<owner>/t3-pstack <verb>` uses `<owner>/t3-pstack` automatically. A remote `--source <owner/repo|git URL>` selects the marketplace while plugin files still come from the installer package you ran. A local directory `--source ./t3-pstack` supplies both and needs no tag. Repeat `--source` on every command, and keep credentials, query strings, and fragments out of URLs or the installer rejects them.
- **Diagnostic flags:** Pass `--catalog <file>` to check sheet targets against saved `orchestrator_capabilities` JSON, or `--json` for structured output.

## Model sheet

`t3-pstack` reads one model sheet per machine at `~/.config/t3-pstack/models.md` (or `$XDG_CONFIG_HOME/t3-pstack/models.md`). Each line maps a role to a T3 provider instance, model, and reasoning options.

Releases before 2.0.0-rc.3 kept `t3-pstack-models.md` in `$CLAUDE_CONFIG_DIR` (`~/.claude`) or `$CODEX_HOME` (`~/.codex`). `install` and `update` move a consistent legacy sheet to the machine path and link each Claude Code and Codex home to it. Where symlinks are refused (like Windows without Developer Mode), the installer writes a copy and `doctor` warns that edits will not sync. Without a machine sheet, the hook and `setup-pstack` still fall back to that legacy file on Claude Code and Codex.

Run setup in a T3 Code thread to read `orchestrator_capabilities` and write a validated sheet:

- **Claude Code, Antigravity:** `/t3-pstack:setup-pstack`
- **Codex:** `$t3-pstack:setup-pstack`
- **OpenCode:** `setup-pstack`
- **Kiro:** `/setup-pstack`

Sheet syntax (checked by `plugins/pstack/skills/setup-pstack/scripts/t3-sheet.mjs`):

- One `<role>: <value>` line per role: lowercase role name, one space after the colon, no indentation or Markdown markup. Blank lines and `#` comments are ignored.
- Concrete entries take `<providerInstanceId>/<modelId>` plus optional space-separated `<optionId>=<value>` pairs. Parsing splits on the first `/`, keeping model IDs with `/` (like `opencode/opencode/deepseek-v4.1-flash-free`) whole. Instance IDs and options come from `orchestrator_capabilities` and vary by machine and provider: `effort` on Claude, `reasoningEffort` on Codex and Grok, `thought_level` on Antigravity, `agent` or `variant` on OpenCode.
- `inherit-parent` (alias `auto`) takes no options and tells `delegate_task` to omit `target`, using the parent thread's model.
- List roles (`arena runners`, `interrogate reviewers`, `arena cross-judge pool`) take comma-separated entries spanning at least two concrete model families with no duplicate concrete targets. A model's family is the first segment of the model ID's last `/` part (`claude`, `gpt`, `gemini`), except `claude-fable-*` is its own family (`claude-fable`). `inherit-parent` and `auto` do not count toward the two-family minimum, though each alias entry still takes a seat in `arena runners` and `interrogate reviewers`.
- `session hook: on` or `session hook: off` on its own line toggles automatic routing in new T3 threads while keeping skills callable.

The nine roles and shipped defaults live in `plugins/pstack/models.json`. Omitted roles use their skill defaults:

- **Default tier** (`claudeAgent/claude-opus-5-5 effort=xhigh`): `feature, refactoring` (one role label), `bug-fix`, `perf-issue`, `hillclimb`, `judgment and prose`.
- **Fast tier** (`claudeAgent/claude-opus-5-5 effort=high`): `swarm workers`.
- **Panels** (`claudeAgent/claude-fable-5-2 effort=high, claudeAgent/claude-opus-5-5 effort=high, antigravity/gemini-4-neon thought_level=xhigh`): `arena runners`, `interrogate reviewers`.
- **Cross-judge pool** (`claudeAgent/claude-opus-5-5 effort=high, antigravity/gemini-4-neon thought_level=xhigh`): `arena cross-judge pool`. Arena picks one judge from this ordered list using a vendor other than the parent thread's. When you have a sheet, second opinions, `show-me-your-work`'s trail review, and `no-prose`'s judge use the same pick. When the list holds only the parent's vendor, the judge or review is skipped and the reply says so. Fable and Claude share one vendor, `inherit-parent` and `auto` never judge, and candidates never run simultaneously.

Retired roles from older sheets pass `doctor` with a warning until `setup-pstack` drops them.

For example, choosing two reviewers from the three-entry default panel looks like this (two is a custom choice, not the default):

```text
interrogate reviewers: claudeAgent/claude-opus-5-5 effort=high, antigravity/gemini-4-neon thought_level=xhigh
```

`interrogate` calls `delegate_task` once per reviewer with `role: "review"` and that entry's `providerInstanceId`, `model`, and `options` in `target` (omitting `target` for `inherit-parent` or `auto`). It copies uncommitted changes into each reviewer's worktree, reruns reported commands, merges duplicates, and prints a dispatch ledger.

The session-start hook reads the sheet when a thread starts, and after compaction on Claude Code and Kiro, so open a fresh thread after editing it. `doctor` checks syntax; pass `--catalog <file>` or run `t3-sheet.mjs <sheet.md> <catalog.json>` to verify targets against your T3 catalog.

## Troubleshooting

The installer separates missing T3 settings (`setup needed`) from installation problems (`incomplete`). Exit 0 means every check passed (warnings still exit 0, so read any `warn` lines). Exit 1 means at least one check failed. Exit 2 means bad CLI arguments or a top-level error such as a credentialed `--source` URL or a non-file entry at `~/.local/share/t3-pstack/off`.

`disable` writes an empty off marker at `~/.local/share/t3-pstack/off` and removes active plugin files where ownership is verified. `enable` clears that marker and reinstalls.

Summary phrases:

- **`T3 on` / `T3 off`:** Reflects `~/.local/share/t3-pstack/off`, not whether setup passed.
- **`setup needed`:** An enabled provider with a CLI on `PATH` lacks its T3 launch setting. Add the printed setting with Sensitive off for non-secret paths, run `update`, then `doctor`.
- **`incomplete`:** A non-launch check failed (missing or changed files, unapproved Codex hook, unknown ownership, standalone leak, or invalid model sheet). Follow each `fix:` line from `doctor`.
- **`standalone clean` / `standalone unchecked`:** `standalone clean` covers checked homes only and can appear alongside `setup needed`. `standalone unchecked` means T3 settings could not be read, a provider home variable was hidden as Sensitive, a CLI was missing, or same-name skills need review.
- **`session hook on` / `session hook off` / `session hook unchecked`:** Shows routing hook state; `skills available on request` appears when `T3 on` and `session hook: off`.
- **`host settings unverified`:** T3's `settings.json` was missing, unreadable, or had zero supported provider instances.

Common issues:

- **Shell leak (`CLAUDE_CODE_PLUGIN_DIRS` or `OPENCODE_CONFIG` includes the T3 plugin):** Remove it from your shell and keep it only in T3 Code's provider Environment.
- **Managed Codex (`is managed by T3 and ignores launch arguments`):** Switch that instance to an existing Codex install.
- **Codex hook untrusted or modified:** Run `npx -y github:chhoumann/t3-pstack update` to re-verify the plugin and approve the hook.
- **OpenCode external `serverUrl` or existing overlay:** Clear `serverUrl` for a dedicated server, or see [OpenCode current setup](OPENCODE.md#current-setup).
- **npm `.gitignore` packaging warning during `install`:** When fetching from GitHub, npm can warn that it used `.gitignore` to decide which files to package. That warning comes from npm and is harmless.

GitHub PR workflows (`babysit` / `watch-pr`, `shipping`) optionally use `gh` and [Bun](https://bun.sh/). Neither is needed to install `t3-pstack` or run local reviews.

To roll back to 2.11.1, follow the [3.0.0 release notes](../CHANGES.md#300---load-pstack-only-on-t3-launches): run `disable`, remove the T3 launch settings above, and run the pinned 2.11.1 install command there. Rolling back restores global installs outside T3 Code:

- Delete the empty off marker (`rm ~/.local/share/t3-pstack/off`, or `Remove-Item ~/.local/share/t3-pstack/off` in PowerShell), or a later `update` removes the global install and leaves `t3-pstack` off.
- Pin `#v2.11.1` on every installer command while staying on 2.11.1.
- Claude Code may still fetch the latest marketplace version and report a version mismatch.

When returning to 3.0.0, run `npx -y github:chhoumann/t3-pstack update` and repeat [Provider settings](#provider-settings).

<!-- README artwork
Edit docs/readme/hero-light.svg, docs/readme/hero-dark.svg, docs/readme/review-light.svg and docs/readme/review-dark.svg directly. All four SVGs use transparent backgrounds and load via <picture> media queries with light fallback.
Wordmarks (538 x 107, displayed at 358 px): paths only with a double-stem p mark and hand-drawn lowercase t3-pstack lettering.
Review diagrams (440 x 358, displayed at 440 px): Inter, Arial, sans-serif text at 23 px and 27 px with 2.25 px rounded quarter-circle paths.
Light palette: text #15191F, secondary label #515C66, lines #69737D, accent #C24317. Dark palette: text #F1F4F7, secondary label #ABB5C1, lines #909BA6, accent #FF956C.
For docs/readme/install-status.png (3.0.0), run the README install command in a clean home with T3 Code and real CLIs. Configure Claude and Codex in T3, then run update, doctor and status. Use a $ prompt, 57 columns and DejaVu Sans Mono at 14 px. At 2x, use 17 × 40 px cells, 32 px top and bottom padding, 27 px left and 28 px right padding, and 32 px gaps. Display at 512 px wide. Crop whole unedited rows, retain warnings and verify exits. Export opaque RGB without metadata.
Refresh for release, output, setup or default changes. Recheck both GitHub themes at desktop and phone widths.
-->
