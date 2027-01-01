<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/hero-light.svg">
    <img src="docs/readme/hero-light.svg" width="358" alt="t3-pstack">
  </picture>
</h1>

`t3-pstack` is a set of skills for [T3 Code](https://github.com/pingdotgg/t3code), ported from Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack). It lets one thread hand parts of a job to different models: one can build while others try to break the change, and only findings proven by a command survive.

With the setup below, `t3-pstack` loads only inside T3 Code. Plain terminal sessions stay separate.

[Install](#install-update-and-check) · [Choose models](#choose-models) · [Orca](https://github.com/chhoumann/orca-pstack)

## Try a review

After setup, open a branch with changes and paste this into a new T3 Code thread:

```text
Use poteto-mode to run
interrogate on my diff.
Report only. No fixes.
```

Your thread sends the diff to separate reviewers, reruns each command they report, merges duplicates, and lists only failures that reproduce. "No verified findings" is a normal result. "No fixes" asks reviewers not to edit files; it is an instruction, not a read-only lock.

## Install, update, and check

Install `t3-pstack` on the machine that runs your agents. You need [T3 Code](https://github.com/pingdotgg/t3code), your agent CLIs on `PATH`, Git, `npm`/`npx`, and Node 20 or later.

Upgrading from 2.x removes older global installs right away; read the [upgrade guide](docs/SETUP.md#upgrading) first.

```shell
npx -y github:chhoumann/t3-pstack install
```

Run this from your home folder so a project's npm config does not interfere. Without a tag, `npx` fetches `main`. The installer copies the files into `~/.local/share/t3-pstack` and prints the settings to add in T3 Code.

### Set up T3 Code

Open **Settings > Providers** in T3 Code and paste the printed settings into each provider you use, including defaults and project overrides. Use the exact absolute paths from the output:

- **Claude Code:** Append `CLAUDE_CODE_PLUGIN_DIRS` in Environment.
- **Codex:** Append the `-c` flag to Launch arguments (or `T3CODE_CODEX_LAUNCH_ARGS` if set). Use an existing Codex install; T3's managed Codex ignores launch arguments.
- **Antigravity:** Nothing to change on 1.5 or later. T3 isolates each instance.
- **OpenCode 1 or 2:** Leave `serverUrl` blank and set `OPENCODE_CONFIG` in Environment.
- **Kiro:** Set the printed `KIRO_HOME` per instance in Environment. You may need to sign in again, and its hook needs `sh`.

The installer never edits T3 Code, so the first run prints `setup needed` and exits 1 until you save these. Turn **Sensitive** off for these paths, keep credentials sensitive, and keep them out of your shell or projects. See [Provider settings](docs/SETUP.md#provider-settings) for separators, hidden Sensitive values, and OpenCode overlays.

Run `update` next so Kiro installs into its folder and your settings are checked:

```shell
npx -y github:chhoumann/t3-pstack update
```

### Check the install

Run `doctor` or `status` from a normal terminal in your home folder to inspect your setup:

```shell
npx -y github:chhoumann/t3-pstack doctor
```

```shell
npx -y github:chhoumann/t3-pstack status
```

`doctor` shows every home, setting, and warning it checked. `status` prints one summary line when clean, or full details when warnings or failures remain. See [Troubleshooting](docs/SETUP.md#troubleshooting) for what each phrase means.

Restart provider servers and open a fresh T3 Code thread.

<details>
<summary>See install and status output</summary>

Terminal excerpts from `t3-pstack` 3.0.0 before and after setup and `update`.

<p align="center">
  <a href="docs/readme/install-status.png"><img src="docs/readme/install-status.png" width="512" alt="T3 install reports setup needed and two failed checks. After provider setup and update, status shows standalone clean, session hook on and two warnings."></a>
</p>

Before setup, `install` exited 1 with `2 checks failed, 2 warnings.` and `T3 on | setup needed | standalone clean | session hook on`.

After adding Claude's plugin path and Codex's launch arguments, `update`, `doctor`, and `status` exited 0 with `Every check passes, 2 warnings.` and `T3 on | standalone clean | session hook on`. The warnings were a disabled OpenCode instance and a missing model sheet.

</details>

## Choose models

Choose which model handles each role by running setup in a T3 Code thread:

- **Claude Code, Antigravity:** `/t3-pstack:setup-pstack`
- **Codex:** `$t3-pstack:setup-pstack`
- **OpenCode:** `setup-pstack`
- **Kiro:** `/setup-pstack`

Setup reads the models T3 Code can run and writes `~/.config/t3-pstack/models.md` (or `$XDG_CONFIG_HOME/t3-pstack/models.md`). Any role you omit uses its skill's default.

The diagram shows one custom review setup: `interrogate reviewers` uses Opus and Gemini instead of the three-model default. Your thread starts a `delegate_task` child for each reviewer, then reruns their commands itself.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/review-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/readme/review-light.svg">
    <img src="docs/readme/review-light.svg" width="440" alt="The interrogate reviewers role selects Opus and Gemini. The thread calls delegate_task for each reviewer and reruns their commands.">
  </picture>
</p>

Instance IDs depend on your T3 setup. See [Model sheet](docs/SETUP.md#model-sheet) for the config line, all nine roles, and syntax.

Open a fresh thread after editing the sheet, then try the [review prompt](#try-a-review). You can also use [`arena`](plugins/pstack/skills/arena/SKILL.md) to compare solutions or [`swarm`](plugins/pstack/skills/swarm/SKILL.md) to split independent work.

## Turn pstack off or on

`disable` turns `t3-pstack` off so agents started by T3 Code stop loading it:

```shell
npx -y github:chhoumann/t3-pstack disable
```

`enable` turns it back on and reinstalls the plugin (this may need network access):

```shell
npx -y github:chhoumann/t3-pstack enable
```

Your T3 Code settings and thread histories stay intact. Restart provider servers and open fresh threads.

To stop automatic routing while keeping skills callable, add `session hook: off` to your model sheet. Check current state with [`status`](#check-the-install).

## Updates

Run [`update`](#set-up-t3-code) after a release or when you add a provider CLI. It updates your local plugin files and refreshes Codex's hook approval, which Codex resets on file changes. If `t3-pstack` is off, `update` leaves it off.

To check one release instead of `main`, pin its tag:

```shell
npx -y github:chhoumann/t3-pstack#v3.1.5 doctor
```

Release notes live in [CHANGES.md](CHANGES.md). For custom paths and forks, see [Custom locations](docs/SETUP.md#custom-locations).

## Coexistence

`t3-pstack` works alongside [orca-pstack](https://github.com/chhoumann/orca-pstack) ([1.0.0 or later](https://github.com/chhoumann/orca-pstack/releases/tag/v1.0.0)) for [Orca](https://github.com/stablyai/orca). Each port keeps its own files, model sheet, and switch; upgrade older versions of each separately.

## Data handling

`t3-pstack` runs no server and collects no telemetry. Anything your agents read, including transcripts, goes to your chosen model providers. Scripts run locally with your permissions, and GitHub workflows use your `gh` login. Report security issues privately via [SECURITY.md](SECURITY.md).

## Contributing and license

Bug reports, doc fixes, and T3 improvements are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

The plugin carries 69 skill directories, 24 of them `principle-*` leaves (short engineering rules skills cite), and 4 agents (bundled personas, separate from your T3 CLIs and models). This port is synced against upstream `aa9d1df`.

`t3-pstack` is [MIT-licensed](LICENSE), with T3 additions © 2026 Christian Bager Bach Houmann. It builds on:

- Lauren Tan's (poteto's) [pstack](https://github.com/cursor/plugins/tree/main/pstack), MIT, © 2026 Lauren Tan.
- [pstack-claude](https://github.com/michael-denyer/pstack-claude), MIT, © 2026 Michael Denyer.
- [cursor-team-kit](https://github.com/cursor/plugins/tree/main/cursor-team-kit) skills, MIT, © 2026 Cursor ([LICENSE-cursor-team-kit](LICENSE-cursor-team-kit)).
- [thermos](https://github.com/cursor/plugins/tree/main/thermos) skills and review personas, MIT, © 2026 Cursor ([LICENSE-thermos](LICENSE-thermos)).

See [NOTICE.md](NOTICE.md) for upstream commits and license details.
