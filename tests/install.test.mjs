// The installer's file-level behavior, on constructed homes: which homes it
// finds, how it retires Claude Code registrations, how it moves the model
// sheet, and what doctor reports. tests/install-e2e.test.mjs drives the real
// CLIs.
import { wired } from "./launch-fixture.mjs";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { doctorAntigravity, installAntigravity } from "../tools/install/antigravity.mjs";
import { retireClaude } from "../tools/install/claude.mjs";
import { AppServer, pinCheck } from "../tools/install/codex.mjs";
import { codexSource, npxOrigin, parseSource, writeAtomic } from "../tools/install/common.mjs";
import { antigravityProfile, discoverHomes } from "../tools/install/homes.mjs";
import { doctorKiro, installKiro } from "../tools/install/kiro.mjs";
import { privateOpenCode, retireOpenCode } from "../tools/install/opencode.mjs";
import { doctorSheet, moveSheet } from "../tools/install/sheet.mjs";
import { t3Env } from "./session-hook-hosts.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const { roles, tiers, retired } = JSON.parse(readFileSync(join(repoRoot, "plugins/pstack/models.json"), "utf8"));
const FIX = "rerun `npx -y github:chhoumann/t3-pstack install`";

const scratch = [];
function tmp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "t3-pstack-install-")));
  scratch.push(dir);
  return dir;
}
afterEach(() => {
  while (scratch.length) rmSync(scratch.pop(), { recursive: true, force: true });
});
const writeJson = (path, value) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
};
const mode = (path) => statSync(path).mode & 0o777;

// The plugin's own skills, and a doctor context that trusts the GitHub repo.
const SKILL = (name) => readFileSync(join(repoRoot, "plugins/pstack/skills", name, "SKILL.md"), "utf8");
const skills = new Map(["how", "why"].map((name) => [name, SKILL(name)]));
const github = parseSource("chhoumann/t3-pstack", "/home/u");
const context = { source: github, trusted: new Set([github.key]), version: "2.0.0-rc.3", skills };

// A `claude` that records each call and changes nothing.
function fakeClaude(list = []) {
  const dir = tmp();
  const bin = join(dir, "claude");
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/calls"\necho '${JSON.stringify(list)}'\n`);
  chmodSync(bin, 0o755);
  return { bin, calls: () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : []) };
}

describe("discoverHomes", () => {
  test("a shadow with a dangling link to shared plugins stays shared", () => {
    const home = tmp();
    const t3 = join(home, ".t3");
    const shared = join(home, ".codex");
    const shadow = join(home, "shadow");
    mkdirSync(shadow);
    mkdirSync(shared);
    writeFileSync(join(shared, "config.toml"), "");
    for (const part of ["config.toml", "plugins"]) symlinkSync(join(shared, part), join(shadow, part));
    writeJson(join(t3, "userdata/settings.json"), { providerInstances: { codex: { driver: "codex", config: { shadowHomePath: shadow } } } });
    const { homes } = discoverHomes({ env: {}, home });
    expect(homes.filter((h) => h.harness === "codex").map((h) => h.dir)).toEqual([shared]);
  });

  test("resolves each home as T3 does and merges the sources that name it", () => {
    const t3 = tmp();
    writeJson(join(t3, "userdata/settings.json"), {
      providerInstances: {
        claudeAgent: { driver: "claudeAgent", enabled: true, config: { binaryPath: "claude", homePath: "" } },
        claude_pool: { driver: "claudeAgent", config: { homePath: "~/.claude_pool", binaryPath: "/opt/bin/claude" } },
        claude_env: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CONFIG_DIR", value: "/opt/claude-env" }] },
        codex: { driver: "codex", config: { homePath: "", shadowHomePath: "~/.codex-acct2" } },
        codex_pool: { driver: "codex", enabled: false, config: { homePath: "/home/u/.codex-pool" } },
        codex_env: { driver: "codex", config: { enabled: false }, environment: [{ name: "CODEX_HOME", value: "/opt/codex-env" }] },
        grok: { driver: "grok", enabled: true },
      },
    });
    const found = discoverHomes({
      env: { T3CODE_HOME: t3, CODEX_HOME: "/home/u/.codex-acct2", CLAUDE_CONFIG_DIR: "/srv/claude" },
      home: "/home/u",
      claudeHomes: ["~/.claude_pool"],
      codexHomes: ["/data/codex"],
    });
    expect(found).toEqual({
      homes: [
        { harness: "claude", dir: "/home/u/.claude", from: ["default", "T3 instance claudeAgent"], bin: "claude" },
        { harness: "codex", dir: "/home/u/.codex", from: ["default", "T3 instance codex"], bin: "codex" },
        { harness: "opencode", dir: "/home/u/.config/opencode", from: ["default"], bin: "opencode" },
        { harness: "claude", dir: "/home/u/.claude_pool", from: ["T3 instance claude_pool", "--claude-home"], bin: "/opt/bin/claude" },
        { harness: "claude", dir: "/opt/claude-env", from: ["T3 instance claude_env"], bin: "claude" },
        { harness: "codex", dir: "/home/u/.codex-pool", from: ["T3 instance codex_pool (disabled)"], bin: "codex" },
        { harness: "codex", dir: "/opt/codex-env", from: ["T3 instance codex_env (disabled)"], bin: "codex" },
        { harness: "antigravity", dir: antigravityProfile(join(t3, "userdata/settings.json"), "antigravity"), from: ["T3 instance antigravity"], bin: null },
        { harness: "claude", dir: "/srv/claude", from: ["CLAUDE_CONFIG_DIR"], bin: "claude" },
        { harness: "codex", dir: "/data/codex", from: ["--codex-home"], bin: "codex" },
      ],
      settings: { path: join(t3, "userdata/settings.json"), instances: 8, error: undefined, secrets: [] },
    });
  });

  test("finds each Antigravity instance's profile where T3 keeps it, and needs no CLI for it", () => {
    const t3 = tmp();
    writeJson(join(t3, "userdata/settings.json"), {
      providerInstances: {
        antigravity: { driver: "antigravity", displayName: "Antigravity", enabled: true },
        agy_work: { driver: "antigravity", enabled: false },
      },
    });
    const found = discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" });
    // T3's own profile for the default instance, as this machine's T3 named it.
    const profiles = join(t3, "userdata/providers/antigravity");
    expect(found.homes.slice(3)).toEqual([
      {
        harness: "antigravity",
        dir: join(profiles, "ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32"),
        from: ["T3 instance antigravity"],
        bin: null,
      },
      { harness: "antigravity", dir: antigravityProfile(join(t3, "userdata/settings.json"), "agy_work"), from: ["T3 instance agy_work (disabled)"], bin: null },
    ]);
    expect(found.settings.instances).toBe(5);
  });

  test("finds each kiro instance's home in its KIRO_HOME, else ~/.kiro, and its CLI, else kiro-cli", () => {
    const t3 = tmp();
    writeJson(join(t3, "userdata/settings.json"), {
      providerInstances: {
        // Kiro settings have no home path, so T3 ignores a homePath there.
        kiro: { driver: "kiro", enabled: false, config: { homePath: "/srv/ignored" } },
        kiro_work: {
          driver: "kiro",
          environment: [{ name: "KIRO_HOME", value: "/home/u/.kiro-work" }],
          config: { binaryPath: "~/bin/kiro-cli", homePath: "/srv/ignored" },
        },
      },
      // The configured kiro instance is the one this override turns on.
      projectSettingsOverrides: { web: { providerInstances: { kiro: { enabled: true } } } },
    });
    const found = discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" });
    expect(found.homes.filter((h) => h.harness === "kiro")).toEqual([
      { harness: "kiro", dir: "/home/u/.kiro", from: ["T3 instance kiro (disabled)"], bin: "kiro-cli" },
      { harness: "kiro", dir: "/home/u/.kiro-work", from: ["T3 instance kiro_work"], bin: "/home/u/bin/kiro-cli" },
    ]);
    expect(found.settings.instances).toBe(6);
  });

  test("finds T3's unconfigured kiro instance only where a project turns it on", () => {
    const t3 = tmp();
    const kiroHomes = (projectSettingsOverrides) => {
      writeJson(join(t3, "userdata/settings.json"), { providerInstances: {}, projectSettingsOverrides });
      return discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" }).homes.filter((h) => h.harness === "kiro");
    };
    expect(kiroHomes({ web: { providerInstances: { kiro: { enabled: false }, codex: { enabled: true } } } })).toEqual([]);
    expect(kiroHomes({ web: {}, api: { providerInstances: { kiro: { enabled: true } } } })).toEqual([
      { harness: "kiro", dir: "/home/u/.kiro", from: ["T3 instance kiro (on in a project)"], bin: "kiro-cli" },
    ]);
  });

  test("finds the shell's KIRO_HOME and each --kiro-home", () => {
    const found = discoverHomes({ env: { T3CODE_HOME: tmp(), KIRO_HOME: "/srv/kiro" }, home: "/home/u", kiroHomes: ["~/.kiro-alt", "/srv/kiro"] });
    expect(found.homes.slice(3)).toEqual([
      { harness: "kiro", dir: "/srv/kiro", from: ["KIRO_HOME", "--kiro-home"], bin: "kiro-cli" },
      { harness: "kiro", dir: "/home/u/.kiro-alt", from: ["--kiro-home"], bin: "kiro-cli" },
    ]);
  });

  test("collapses `..` in a KIRO_HOME before it resolves symlinks, as kiro-cli does", () => {
    const root = tmp();
    mkdirSync(join(root, "x/y"), { recursive: true });
    mkdirSync(join(root, "x/c"));
    symlinkSync(join(root, "x/y"), join(root, "link-b"));
    const found = discoverHomes({ env: { T3CODE_HOME: tmp(), KIRO_HOME: `${root}/link-b/../c` }, home: "/home/u" });
    expect(found.homes.slice(3)).toEqual([{ harness: "kiro", dir: join(root, "c"), from: ["KIRO_HOME"], bin: "kiro-cli" }]);
  });

  test("expands a leading ~ in an instance's home variable and binary as T3 does", () => {
    const t3 = tmp();
    writeJson(join(t3, "userdata/settings.json"), {
      providerInstances: {
        claude_env: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CONFIG_DIR", value: "~/.claude-env" }], config: { binaryPath: "~/bin/claude" } },
        codex_env: { driver: "codex", environment: [{ name: "CODEX_HOME", value: "~\\.codex-env" }] },
      },
    });
    const { homes } = discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" });
    expect(homes.slice(3).filter((h) => h.harness !== "antigravity")).toEqual([
      { harness: "claude", dir: "/home/u/.claude-env", from: ["T3 instance claude_env"], bin: "/home/u/bin/claude" },
      { harness: "codex", dir: "/home/u/.codex-env", from: ["T3 instance codex_env"], bin: "codex" },
    ]);
  });

  test("reports T3 settings that do not parse without quoting them", () => {
    const t3 = tmp();
    mkdirSync(join(t3, "userdata"), { recursive: true });
    writeFileSync(join(t3, "userdata/settings.json"), '{"providerInstances": {"codex": {"environment": [{"name": "OPENAI_API_KEY", "value": "sk-live-123');
    expect(discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" }).settings).toEqual({
      path: join(t3, "userdata/settings.json"),
      instances: 0,
      error: "invalid JSON",
      secrets: [],
    });
  });

  test("reads T3 settings that PowerShell wrote with a UTF-8 byte-order mark", () => {
    const t3 = tmp();
    mkdirSync(join(t3, "userdata"), { recursive: true });
    const settings = { providerInstances: { antigravity: { driver: "antigravity", enabled: true } } };
    writeFileSync(join(t3, "userdata/settings.json"), `\uFEFF${JSON.stringify(settings)}\n`);
    const found = discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" });
    expect(found.settings).toEqual({ path: join(t3, "userdata/settings.json"), instances: 4, error: undefined, secrets: [] });
    expect(found.homes.map((h) => h.harness)).toEqual(["claude", "codex", "opencode", "antigravity"]);
  });

  test("falls back to the defaults when T3's settings are missing", () => {
    const t3 = tmp();
    expect(discoverHomes({ env: { T3CODE_HOME: t3 }, home: "/home/u" })).toEqual({
      homes: [
        { harness: "claude", dir: "/home/u/.claude", from: ["default"], bin: "claude" },
        { harness: "codex", dir: "/home/u/.codex", from: ["default"], bin: "codex" },
        { harness: "opencode", dir: "/home/u/.config/opencode", from: ["default"], bin: "opencode" },
      ],
      settings: { path: join(t3, "userdata/settings.json"), instances: 0, error: "not found", secrets: [] },
    });
  });

  // OpenCode reads one config folder in every session, T3's included.
  test("finds OpenCode's config folder in XDG_CONFIG_HOME, else ~/.config, and its CLI", () => {
    const opencode = (env) => discoverHomes({ env: { T3CODE_HOME: tmp(), ...env }, home: "/home/u" }).homes.filter((h) => h.harness === "opencode");
    expect(opencode({ XDG_CONFIG_HOME: "/srv/xdg" })).toEqual([{ harness: "opencode", dir: "/srv/xdg/opencode", from: ["XDG_CONFIG_HOME"], bin: "opencode" }]);
    expect(opencode({ XDG_CONFIG_HOME: " " })).toEqual([{ harness: "opencode", dir: "/home/u/.config/opencode", from: ["default"], bin: "opencode" }]);
  });
});

describe("Claude Code migration", () => {
  test("an enabled standalone listing fails even without a settings entry", () => {
    const cli = fakeClaude([{ id: "t3-pstack@t3-pstack", enabled: true }]);
    const checks = retireClaude({ dir: tmp(), bin: cli.bin }, context, false);
    expect(checks.find((c) => c.name === "standalone").ok).toBe(false);
  });

  test("reports local and project registrations and leaves those scopes alone", () => {
    const dir = tmp();
    const id = "t3-pstack@t3-pstack";
    const project = { scope: "project", projectPath: tmp() };
    writeJson(join(dir, "plugins/installed_plugins.json"), { plugins: { [id]: [project] } });
    writeJson(join(dir, "settings.local.json"), { enabledPlugins: { [id]: true } });
    writeJson(join(dir, "plugins/known_marketplaces.json"), {
      "t3-pstack": { source: { source: "github", repo: "chhoumann/t3-pstack" }, installLocation: repoRoot },
    });
    const cli = fakeClaude();
    const checks = retireClaude({ dir, bin: cli.bin }, context, true);
    expect(cli.calls()).toEqual(["plugin list --json"]);
    expect(checks[0].detail).toContain(project.projectPath);
    expect(checks[1].detail).toContain("settings.local.json");
  });

  test("plain copies fail while other skills of the same name only warn", () => {
    const dir = tmp();
    for (const name of ["how", "why"]) mkdirSync(join(dir, "skills", name), { recursive: true });
    writeFileSync(join(dir, "skills/how/SKILL.md"), SKILL("how").replaceAll("\n", "\r\n"));
    writeFileSync(join(dir, "skills/why/SKILL.md"), "my own");
    const checks = retireClaude({ dir, bin: fakeClaude().bin }, context, false);
    const issues = checks.filter((c) => !c.ok).map((c) => [c.name, !!c.warn]);
    expect(issues.sort()).toEqual([["plain skill", false], ["same-name skills", true]]);
  });

  test("a missing marketplace does not hide other standalone exposure", () => {
    const dir = tmp();
    const cli = fakeClaude();
    writeJson(join(dir, "settings.json"), { enabledPlugins: { "t3-pstack@t3-pstack": true } });
    writeJson(join(dir, "managed-settings.json"), { enabledPlugins: { "t3-pstack@t3-pstack": true } });
    const checks = retireClaude({ dir, bin: cli.bin }, context, true);
    expect(checks.map((c) => c.name)).toEqual(["marketplace", "scope", "standalone"]);
    expect(checks[0].fix).toContain("enabledPlugins");
    expect(cli.calls()).toEqual(["plugin list --json"]);
  });

  test("invalid settings never appear in diagnostics", () => {
    const dir = tmp();
    writeFileSync(join(dir, "settings.json"), "{secret");
    expect(() => retireClaude({ dir }, context, false)).toThrow(new Error(`${join(dir, "settings.json")}: invalid JSON`));
  });
});

describe("--source", () => {
  test("a marketplace URL matches its credential-free source without exposing secrets", () => {
    const source = codexSource({ source_type: "git", source: "https://user:token@github.com/example/t3-pstack.git" });
    expect(source.label).toBe("https://github.com/example/t3-pstack.git");
    expect(source.key).toBe(parseSource(source.label, tmp()).key);
    const ssh = "ssh://git@github.com/example/t3-pstack.git";
    expect(codexSource({ source_type: "git", source: ssh }).label).toBe(ssh);
  });

  test("an opaque marketplace has no printable credentials", () => {
    expect(codexSource({ source_type: "other", value: "private" }).label).not.toContain("private");
  });

  test("reads owner/repo as GitHub even where that relative directory exists, and a URL to the same repository as the same source", () => {
    const cwd = tmp();
    mkdirSync(join(cwd, "chhoumann/t3-pstack"), { recursive: true });
    const r = spawnSync(process.execPath, [join(repoRoot, "tools/install.mjs"), "doctor", "--source", "chhoumann/t3-pstack", "--json"], {
      cwd,
      env: { HOME: tmp(), PATH: tmp() },
      encoding: "utf8",
    });
    expect({ status: r.status, stderr: r.stderr, source: JSON.parse(r.stdout).source }).toEqual({
      status: 1,
      stderr: "",
      source: "chhoumann/t3-pstack",
    });
    expect(parseSource("git@github.com:ChHoumann/t3-pstack.git", "/home/u").key).toBe(github.key);
    expect(parseSource("https://github.com/chhoumann/t3-pstack", "/home/u").key).toBe(github.key);
    expect(() => parseSource("./missing", cwd)).toThrow("--source ./missing: not owner/repo, a Git URL, or an existing directory");
  });

  test("is in every fix doctor prints, and a GitHub --source runs that repository's installer", () => {
    const claude = fakeClaude();
    const doctor = (source) => {
      const r = spawnSync(process.execPath, [join(repoRoot, "tools/install.mjs"), "doctor", "--source", source, "--json"], {
        env: { HOME: tmp(), PATH: join(claude.bin, "..") },
        encoding: "utf8",
      });
      return JSON.parse(r.stdout).settings.checks.find((c) => c.name === "Claude plugin").fix;
    };
    expect(doctor("someone/t3-pstack")).toBe("rerun `npx -y github:someone/t3-pstack install --source someone/t3-pstack`");
    const local = resolve(repoRoot);
    expect(doctor(local)).toBe(`rerun \`npx -y github:chhoumann/t3-pstack install --source ${local}\``);

  });
});

describe("files the installer replaces", () => {
  test("keep their mode", () => {
    const path = join(tmp(), "settings.json");
    writeFileSync(path, "{}\n", { mode: 0o600 });
    writeAtomic(path, '{"a": 1}\n');
    expect([readFileSync(path, "utf8"), mode(path)]).toEqual(['{"a": 1}\n', 0o600]);
  });
});

describe("codex app-server output", () => {
  // Feed stdout directly so pipe buffering cannot change the chunk boundaries.
  function idleServer() {
    const dir = tmp();
    const bin = join(dir, "codex");
    writeFileSync(bin, "#!/bin/sh\nexec cat >/dev/null\n", { mode: 0o755 });
    return new AppServer({ dir, bin }, []);
  }

  test("does not rescan the growing plugin/list reply for each chunk", async () => {
    const server = idleServer();
    try {
      const reply = server.request("plugin/list", {});
      const chunks = ['{"id":1,', '"result":', '"plugins"}'].map((s) => Buffer.from(s));
      // Count the search ranges before the first newline, independent of CPU speed.
      let searched;
      const strings = spyOn(String.prototype, "indexOf");
      const buffers = spyOn(Buffer.prototype, "indexOf");
      try {
        for (const chunk of chunks) server.proc.stdout.emit("data", chunk);
        searched = [...strings.mock.contexts, ...buffers.mock.contexts].reduce((sum, s) => sum + s.length, 0);
      } finally {
        buffers.mockRestore();
        strings.mockRestore();
      }
      server.proc.stdout.emit("data", Buffer.from("\n"));
      expect(await reply).toBe("plugins");
      expect(searched, "newline search rescanned earlier chunks").toBe(Buffer.concat(chunks).length);
    } finally {
      server.close();
    }
  });

  test("preserves split UTF-8 and reads multiple lines ending at a chunk boundary", async () => {
    const server = idleServer();
    try {
      const reply = server.request("plugin/list", {});
      const data = Buffer.from('{"id":1,"result":"🔌"}\n{"method":"ready"}\n');
      const split = data.indexOf("🔌") + 1;
      server.proc.stdout.push(data.subarray(0, split));
      server.proc.stdout.push(data.subarray(split));
      server.proc.stdout.push(Buffer.from('{"method":"done"}\n'));
      expect(await reply, "UTF-8 character split across chunks").toBe("🔌");
      expect(server.notifications).toEqual([{ method: "ready" }, { method: "done" }]);
    } finally {
      server.close();
    }
  });

  test("non-JSON output fails the request instead of crashing the run", async () => {
    const dir = tmp();
    const bin = join(dir, "codex");
    writeFileSync(bin, "#!/bin/sh\necho 'token sk-live-123 expired'\nexec cat >/dev/null\n");
    chmodSync(bin, 0o755);
    await expect(AppServer.start({ dir, bin })).rejects.toThrow(new Error("codex app-server printed a line that is not JSON-RPC"));
  });
});

describe("doctor's check of a Codex marketplace's pin", () => {
  test("passes on this release's tag, and on a local directory, which has no tag", () => {
    const git = { source_type: "git", source: "https://github.com/chhoumann/t3-pstack.git" };
    const pin = (marketplace) => pinCheck(marketplace, "v2.2.5", FIX);
    expect(pin({ ...git, ref: "v2.2.5" })).toEqual({ name: "marketplace pin", ok: true, detail: "v2.2.5" });
    expect(pin({ source_type: "local", source: "/src/t3-pstack" })).toEqual({
      name: "marketplace pin",
      ok: true,
      detail: "none, since a local directory has no tag",
    });
    expect([git, { ...git, ref: "v2.2.3" }, { ...git, ref: "main" }, undefined].map(pin)).toEqual(
      ["none, expected v2.2.5", "v2.2.3, expected v2.2.5", "main, expected v2.2.5", "no marketplace"].map((detail) => ({
        name: "marketplace pin",
        ok: false,
        detail,
        fix: FIX,
      })),
    );
  });
});

describe("the model sheet", () => {
  const SHEET = "# budget: large (xhigh)\nbug-fix: inherit-parent\nsession hook: on\n";

  function machine() {
    const root = tmp();
    const homes = [".claude", ".codex", ".codex-pool", ".claude-never-run"].map((name) => ({ dir: join(root, name) }));
    for (const { dir } of homes.slice(0, 3)) mkdirSync(dir);
    return { root, homes, sheet: join(root, ".config/t3-pstack/models.md") };
  }

  test("moves a linked home sheet to the machine path once and links every existing home to it", () => {
    const { root, homes, sheet } = machine();
    writeFileSync(join(root, ".claude/t3-pstack-models.md"), SHEET);
    symlinkSync(join(root, ".claude/t3-pstack-models.md"), join(root, ".codex/t3-pstack-models.md"));

    expect(moveSheet(sheet, homes)).toEqual([
      `moved the sheet from ${join(root, ".claude/t3-pstack-models.md")}`,
      `linked ${join(root, ".claude/t3-pstack-models.md")} to it`,
      `linked ${join(root, ".codex-pool/t3-pstack-models.md")} to it`,
    ]);
    expect(readFileSync(sheet, "utf8")).toBe(SHEET);
    expect(readlinkSync(join(root, ".claude/t3-pstack-models.md"))).toBe(sheet);
    expect(readlinkSync(join(root, ".codex/t3-pstack-models.md"))).toBe(join(root, ".claude/t3-pstack-models.md"));
    expect(readlinkSync(join(root, ".codex-pool/t3-pstack-models.md"))).toBe(sheet);
    expect(existsSync(join(root, ".claude-never-run"))).toBe(false);

    expect(moveSheet(sheet, homes)).toEqual([]);
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX })).toEqual([
      { name: "machine sheet valid", ok: true, detail: "every line parses (pass --catalog to check targets)" },
      { name: "home sheets", ok: true, detail: "none differ from it" },
    ]);
  });

  test("links the machine path to a home sheet's file outside every home instead of copying it", () => {
    const { root, homes, sheet } = machine();
    const dotfiles = join(root, "dotfiles/t3-pstack-models.md");
    mkdirSync(join(root, "dotfiles"));
    writeFileSync(dotfiles, SHEET);
    symlinkSync(dotfiles, join(root, ".claude/t3-pstack-models.md"));
    writeFileSync(join(root, ".codex/t3-pstack-models.md"), SHEET);

    expect(moveSheet(sheet, homes)).toEqual([
      `linked the sheet to ${dotfiles}`,
      `linked ${join(root, ".codex/t3-pstack-models.md")} to it`,
      `linked ${join(root, ".codex-pool/t3-pstack-models.md")} to it`,
    ]);
    expect(readlinkSync(sheet)).toBe(dotfiles);
    expect(readlinkSync(join(root, ".claude/t3-pstack-models.md"))).toBe(dotfiles);
    expect(readFileSync(dotfiles, "utf8")).toBe(SHEET);
    expect(moveSheet(sheet, homes)).toEqual([]);
  });

  test("keeps a home sheet that links to another file, even one that matches the machine sheet", () => {
    const { root, homes, sheet } = machine();
    mkdirSync(join(root, ".config/t3-pstack"), { recursive: true });
    writeFileSync(sheet, SHEET);
    mkdirSync(join(root, "dotfiles"));
    writeFileSync(join(root, "dotfiles/models.md"), SHEET);
    symlinkSync(join(root, "dotfiles/models.md"), join(root, ".claude/t3-pstack-models.md"));

    expect(moveSheet(sheet, homes)).toEqual([
      `linked ${join(root, ".codex/t3-pstack-models.md")} to it`,
      `linked ${join(root, ".codex-pool/t3-pstack-models.md")} to it`,
    ]);
    expect(readlinkSync(join(root, ".claude/t3-pstack-models.md"))).toBe(join(root, "dotfiles/models.md"));
  });

  test("copies the sheet into each home where symlinks fail with EPERM, as on Windows without Developer Mode, and doctor warns", () => {
    const { root, homes, sheet } = machine();
    const [claude, codex, pool] = homes.map(({ dir }) => join(dir, "t3-pstack-models.md"));
    writeFileSync(claude, SHEET);
    const eperm = spyOn(fs, "symlinkSync").mockImplementation((_, path) => {
      throw Object.assign(new Error(`EPERM: operation not permitted, symlink '${sheet}' -> '${path}'`), { code: "EPERM" });
    });
    try {
      expect(moveSheet(sheet, homes)).toEqual([
        `moved the sheet from ${claude}`,
        `copied it to ${codex}, since this system refused a symlink`,
        `copied it to ${pool}, since this system refused a symlink`,
      ]);
      for (const path of [sheet, claude, codex, pool]) expect([lstatSync(path).isSymbolicLink(), readFileSync(path, "utf8")]).toEqual([false, SHEET]);
      expect(existsSync(join(root, ".claude-never-run"))).toBe(false);
      expect(moveSheet(sheet, homes)).toEqual([]);
      expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX })).toEqual([
        { name: "machine sheet valid", ok: true, detail: "every line parses (pass --catalog to check targets)" },
        { name: "home sheets", ok: true, detail: "none differ from it" },
        {
          name: "home sheet copies",
          ok: false,
          detail: `${claude}, ${codex}, ${pool} copy it and won't follow later edits to it`,
          fix: `${FIX} to link each; on Windows, turn on Developer Mode first`,
          warn: true,
        },
      ]);
    } finally {
      eperm.mockRestore();
    }
    expect(moveSheet(sheet, homes)).toEqual([`linked ${claude} to it`, `linked ${codex} to it`, `linked ${pool} to it`]);
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX }).filter((c) => !c.ok)).toEqual([]);
  });

  test("moves a sheet with its mode, and leaves a file beside it that only shares the old temp name", () => {
    const { root, homes, sheet } = machine();
    writeFileSync(join(root, ".claude/t3-pstack-models.md"), SHEET, { mode: 0o600 });
    writeFileSync(join(root, ".claude/t3-pstack-models.md.t3-pstack-link"), "mine\n");

    moveSheet(sheet, homes);
    expect(mode(sheet)).toBe(0o600);
    expect(readFileSync(join(root, ".claude/t3-pstack-models.md.t3-pstack-link"), "utf8")).toBe("mine\n");
    expect(readdirSync(join(root, ".claude")).sort()).toEqual(["t3-pstack-models.md", "t3-pstack-models.md.t3-pstack-link"]);
  });

  test("leaves home sheets that disagree, and doctor says so", () => {
    const { root, homes, sheet } = machine();
    writeFileSync(join(root, ".claude/t3-pstack-models.md"), SHEET);
    writeFileSync(join(root, ".codex/t3-pstack-models.md"), "session hook: off\n");

    expect(moveSheet(sheet, homes)).toEqual([]);
    expect(existsSync(sheet)).toBe(false);
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX })).toEqual([
      {
        name: "machine sheet",
        ok: false,
        detail: `missing; ${join(root, ".claude/t3-pstack-models.md")}, ${join(root, ".codex/t3-pstack-models.md")} differ, so the installer leaves them`,
        fix: `keep one, then ${FIX}`,
      },
    ]);
  });

  test("keeps a home sheet that differs from an existing machine sheet, and links one that matches", () => {
    const { root, homes, sheet } = machine();
    mkdirSync(join(root, ".config/t3-pstack"), { recursive: true });
    writeFileSync(sheet, SHEET);
    writeFileSync(join(root, ".claude/t3-pstack-models.md"), SHEET);
    writeFileSync(join(root, ".codex/t3-pstack-models.md"), "session hook: off\n");

    expect(moveSheet(sheet, homes)).toEqual([
      `linked ${join(root, ".claude/t3-pstack-models.md")} to it`,
      `linked ${join(root, ".codex-pool/t3-pstack-models.md")} to it`,
    ]);
    expect(lstatSync(join(root, ".codex/t3-pstack-models.md")).isSymbolicLink()).toBe(false);
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX })[1]).toEqual({
      name: "home sheets",
      ok: false,
      detail: `${join(root, ".codex/t3-pstack-models.md")} differ from the machine sheet`,
      fix: `move each aside, then ${FIX} to link it`,
    });
  });

  test("doctor warns without a sheet and fails on a malformed one", () => {
    const { homes, sheet } = machine();
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX })).toEqual([
      {
        name: "machine sheet",
        ok: false,
        detail: "none, so every role runs on its skill's defaults",
        fix: "run /t3-pstack:setup-pstack in a T3 thread",
        warn: true,
      },
    ]);
    mkdirSync(join(sheet, ".."), { recursive: true });
    writeFileSync(sheet, "bug-fix: claude-opus\nhow critics: inherit-parent\n");
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, hint: FIX })[0]).toEqual({
      name: "machine sheet valid",
      ok: false,
      detail: 'bug-fix: "claude-opus" does not start with <providerInstanceId>/<modelId>; "how critics" is not a pstack role',
      fix: "run /t3-pstack:setup-pstack in a T3 thread",
    });
  });

  test("doctor passes a sheet that still carries retired lines, and warns that setup-pstack drops them", () => {
    const { homes, sheet } = machine();
    mkdirSync(join(sheet, ".."), { recursive: true });
    const released = [
      "bug-fix: claudeAgent/claude-opus-5-5 effort=xhigh",
      "how explorer: claudeAgent/claude-opus-5-5 effort=medium",
      "hardest tasks: claudeAgent/claude-fable-5-2 effort=max",
      "reflect tooling: claudeAgent/claude-opus-5-5 effort=high fastMode=true",
    ];
    writeFileSync(sheet, `${released.join("\n")}\n`);
    expect(doctorSheet(sheet, homes, { catalog: null, roles, tiers, retired, hint: FIX })).toEqual([
      { name: "machine sheet valid", ok: true, detail: "every line parses (pass --catalog to check targets)" },
      { name: "home sheets", ok: true, detail: "none differ from it" },
      {
        name: "retired roles",
        ok: false,
        detail: 'no skill reads "how explorer", "hardest tasks", "reflect tooling"',
        fix: "run /t3-pstack:setup-pstack in a T3 thread, which drops them",
        warn: true,
      },
    ]);
  });
});

const treeState = (dir) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path, entry.isSymbolicLink() ? { link: readlinkSync(path) } : readFileSync(path)];
      }),
  );

// An Antigravity profile as T3 leaves it after a first start, holding agy's
// own config and no plugin.
function antigravityHome() {
  const dir = tmp();
  writeJson(join(dir, "config/config.json"), { plugins: { swarm: { enabled: true } } });
  return { harness: "antigravity", dir, from: ["T3 instance antigravity"], bin: null };
}
const pluginRoot = join(repoRoot, "plugins/pstack");
const shipped = JSON.parse(readFileSync(join(pluginRoot, ".antigravity-plugin/plugin.json"), "utf8")).version;
const agy = { pluginRoot, version: shipped, skills, hint: FIX };
const installedAt = (home) => join(home.dir, "config/plugins/t3-pstack");
function editablePluginCopy() {
  const root = join(tmp(), "pstack");
  cpSync(pluginRoot, root, { recursive: true });
  return root;
}
const NON_HOOK_FILES = ["skills/setup-pstack/scripts/t3-sheet.mjs", "skills/how/SKILL.md", "agents/poteto-agent.md"];
// The hooks file agy reads from the copy, which runs its command in the copy
// with `sh -c` on Unix and `cmd /c` on Windows.
const agyHooks = (home) => JSON.parse(readFileSync(join(installedAt(home), "hooks.json"), "utf8"));
const agyHook = (command) => ({ "t3-pstack": { SessionStart: [{ type: "command", command }] } });
const SH_HOOK = agyHook("sh ./hooks/session-start.sh antigravity");
const POWERSHELL_HOOK = agyHook("powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./hooks/session-start.ps1 antigravity");

describe("Antigravity", () => {
  test("copies the plugin into the profile, where agy discovers it, and a second run changes nothing", () => {
    const home = antigravityHome();
    expect(installAntigravity(home, agy)).toEqual([`installed ${shipped}`]);
    for (const file of [".antigravity-plugin/plugin.json", "hooks/session-start.sh", "hooks/session-start.ps1", "skills/poteto-mode/SKILL.md"]) {
      expect(readFileSync(join(installedAt(home), file))).toEqual(readFileSync(join(pluginRoot, file)));
    }
    expect(agyHooks(home)).toEqual(process.platform === "win32" ? POWERSHELL_HOOK : SH_HOOK);
    expect(installAntigravity(home, agy)).toEqual([]);
    expect(readdirSync(join(home.dir, "config/plugins"))).toEqual(["t3-pstack"]);
    expect(doctorAntigravity(home, agy)).toEqual([
      { name: "installed", ok: true, detail: shipped },
      { name: "enabled", ok: true, detail: "yes" },
    ]);
  });

  test("replaces an older copy whole, so a file the release dropped goes with it", () => {
    const home = antigravityHome();
    installAntigravity(home, agy);
    writeJson(join(installedAt(home), ".antigravity-plugin/plugin.json"), { name: "t3-pstack", version: "2.3.0" });
    writeFileSync(join(installedAt(home), "dropped.md"), "gone in this release\n");
    expect(doctorAntigravity(home, agy)[0]).toEqual({ name: "installed", ok: false, detail: `2.3.0, expected ${shipped}`, fix: FIX });
    const steps = installAntigravity(home, agy);
    expect(steps[0]).toContain("saved unrecognized files");
    expect(steps[1]).toBe(`updated 2.3.0 to ${shipped}`);
    expect(existsSync(join(installedAt(home), "dropped.md"))).toBe(false);
    expect(readdirSync(join(home.dir, "config/plugins"))).toEqual(["t3-pstack"]);
  });

  test("reinstalls a copy whose skills are missing", () => {
    const home = antigravityHome();
    installAntigravity(home, agy);
    rmSync(join(installedAt(home), "skills/how"), { recursive: true });
    expect(doctorAntigravity(home, agy)[0]).toMatchObject({ ok: false, detail: `${shipped}, but its files at ${installedAt(home)} are missing or changed` });
    expect(installAntigravity(home, agy)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
    expect(existsSync(join(installedAt(home), "skills/how/SKILL.md"))).toBe(true);
  });

  test("reinstalls a copy whose session-start hook files are missing or changed", () => {
    const remove = (path) => rmSync(path);
    const change = (path) => writeFileSync(path, "changed\n");
    for (const [file, damage] of [
      ["hooks/session-start.sh", remove],
      ["hooks/session-start.ps1", remove],
      ["hooks/session-start-context.md", change],
      ["skills/setup-pstack/scripts/read-sheet.sh", remove],
    ]) {
      const home = antigravityHome();
      installAntigravity(home, agy);
      damage(join(installedAt(home), file));
      expect(doctorAntigravity(home, agy)[0]).toMatchObject({ ok: false, detail: `${shipped}, but its files at ${installedAt(home)} are missing or changed` });
      expect(installAntigravity(home, agy)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
      expect(readFileSync(join(installedAt(home), file))).toEqual(readFileSync(join(pluginRoot, file)));
    }
  });

  test.each(["source", "installed copy"])("reinstalls at the same version when a file no hook reads changes in the %s", (changed) => {
    for (const file of NON_HOOK_FILES) {
      const home = antigravityHome();
      const context = { ...agy, pluginRoot: editablePluginCopy() };
      installAntigravity(home, context);
      writeFileSync(join(changed === "source" ? context.pluginRoot : installedAt(home), file), "changed\n");
      expect(doctorAntigravity(home, context)[0]).toEqual({ name: "installed", ok: false, detail: `${shipped}, but its files at ${installedAt(home)} are missing or changed`, fix: FIX });
      expect(installAntigravity(home, context)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
      expect(readFileSync(join(installedAt(home), file))).toEqual(readFileSync(join(context.pluginRoot, file)));
      expect(installAntigravity(home, context)).toEqual([]);
      expect(doctorAntigravity(home, context)[0]).toEqual({ name: "installed", ok: true, detail: shipped });
    }
  });

  test.each([
    ["skills/how/SKILL.md", "link"],
    ["hooks.json", "link"],
    ["hooks.json", "directory"],
  ])("replaces %s when it is a %s, and saves what was there outside the plugins folder", (file, kind) => {
    const home = antigravityHome();
    installAntigravity(home, agy);
    const path = join(installedAt(home), file);
    const text = readFileSync(path, "utf8");
    const target = join(tmp(), "target");
    writeFileSync(target, text);
    rmSync(path);
    if (kind === "link") symlinkSync(target, path);
    else writeJson(join(path, "mine.json"), { mine: true });
    expect(doctorAntigravity(home, agy)[0]).toMatchObject({ ok: false, detail: `${shipped}, but its files at ${installedAt(home)} are missing or changed` });
    const steps = installAntigravity(home, agy);
    expect(steps).toEqual([expect.stringContaining("saved unrecognized files"), `reinstalled ${shipped}, whose files were missing or changed`]);
    expect(lstatSync(path).isFile()).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(text);
    const saved = join(home.dir, "config", readdirSync(join(home.dir, "config")).find((name) => name.startsWith("t3-pstack.saved-")), file);
    if (kind === "link") expect(readlinkSync(saved)).toBe(target);
    else expect(JSON.parse(readFileSync(join(saved, "mine.json"), "utf8"))).toEqual({ mine: true });
    expect(readFileSync(target, "utf8")).toBe(text);
    expect(installAntigravity(home, agy)).toEqual([]);
    expect(doctorAntigravity(home, agy)[0]).toEqual({ name: "installed", ok: true, detail: shipped });
  });

  // The plugin's own root hooks.json is Devin's, which agy cannot read.
  test("rewrites a hooks.json that is missing, Devin's, or another platform's", () => {
    const linux = { ...agy, platform: "linux" };
    for (const damage of [
      (path) => rmSync(path),
      (path) => cpSync(join(pluginRoot, "hooks.json"), path),
      (path) => writeFileSync(path, `${JSON.stringify(POWERSHELL_HOOK, null, 2)}\n`),
    ]) {
      const home = antigravityHome();
      installAntigravity(home, linux);
      damage(join(installedAt(home), "hooks.json"));
      expect(doctorAntigravity(home, linux)[0]).toMatchObject({ ok: false, detail: `${shipped}, but its files at ${installedAt(home)} are missing or changed` });
      expect(installAntigravity(home, linux)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
      expect(agyHooks(home)).toEqual(SH_HOOK);
      expect(doctorAntigravity(home, linux)[0]).toEqual({ name: "installed", ok: true, detail: shipped });
    }
  });

  // Antigravity runs a hook with `cmd /c` on Windows, where `sh` is missing.
  test("on Windows, writes a hooks.json that runs the PowerShell hook, and a second run changes nothing", () => {
    const windows = { ...agy, platform: "win32" };
    const home = antigravityHome();
    expect(installAntigravity(home, windows)).toEqual([`installed ${shipped}`]);
    expect(agyHooks(home)).toEqual(POWERSHELL_HOOK);
    expect(installAntigravity(home, windows)).toEqual([]);
    expect(doctorAntigravity(home, windows)).toEqual([
      { name: "installed", ok: true, detail: shipped },
      { name: "enabled", ok: true, detail: "yes" },
    ]);
    expect(doctorAntigravity(home, { ...agy, platform: "linux" })[0]).toMatchObject({ ok: false });
  });

  // 2.5.0 to 2.7.2 copied the plugin's root hooks.json, which ran `sh` on every platform.
  test.each([
    ["linux", SH_HOOK],
    ["win32", POWERSHELL_HOOK],
  ])("updates a 2.5.0 to 2.7.2 copy on %s to this platform's hooks.json", (platform, hooks) => {
    const context = { ...agy, platform };
    const home = antigravityHome();
    installAntigravity(home, context);
    writeJson(join(installedAt(home), ".antigravity-plugin/plugin.json"), { name: "t3-pstack", version: "2.5.0" });
    writeFileSync(join(installedAt(home), "hooks.json"), `${JSON.stringify(SH_HOOK, null, 2)}\n`);
    expect(installAntigravity(home, context)).toEqual([`updated 2.5.0 to ${shipped}`]);
    expect(agyHooks(home)).toEqual(hooks);
    expect(installAntigravity(home, context)).toEqual([]);
    expect(doctorAntigravity(home, context).every((c) => c.ok)).toBe(true);
  });

  test("creates a profile T3 has not started yet, private as T3 keeps it", () => {
    const home = { harness: "antigravity", dir: join(tmp(), "providers/antigravity/abc"), from: [], bin: null };
    expect(installAntigravity(home, agy)).toEqual([`installed ${shipped}`]);
    expect(mode(home.dir)).toBe(0o700);
    expect(doctorAntigravity(home, agy).every((c) => c.ok)).toBe(true);
  });

  test("doctor fails a plugin the profile's config turns off, and never edits that config", () => {
    const home = antigravityHome();
    installAntigravity(home, agy);
    const config = join(home.dir, "config/config.json");
    writeJson(config, { plugins: { "t3-pstack": { enabled: false } } });
    expect(installAntigravity(home, agy)).toEqual([]);
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({ plugins: { "t3-pstack": { enabled: false } } });
    expect(doctorAntigravity(home, agy)[1]).toEqual({
      name: "enabled",
      ok: false,
      detail: `no, ${config} turns it off`,
      fix: 'turn t3-pstack on in that file\'s "plugins" map',
    });
  });

  test("doctor reads a profile config.json that PowerShell wrote with a UTF-8 byte-order mark", () => {
    const home = antigravityHome();
    const config = join(home.dir, "config/config.json");
    writeFileSync(config, `\uFEFF${JSON.stringify({ plugins: { "t3-pstack": { enabled: false } } })}\n`);
    expect(installAntigravity(home, agy)).toEqual([`installed ${shipped}`]);
    expect(doctorAntigravity(home, agy)[1]).toEqual({
      name: "enabled",
      ok: false,
      detail: `no, ${config} turns it off`,
      fix: 'turn t3-pstack on in that file\'s "plugins" map',
    });
  });

  test("the installer CLI installs into each Antigravity profile, with no claude or codex on PATH", () => {
    const user = tmp();
    const bin = join(user, "bin");
    mkdirSync(bin);
    symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
    const settings = join(user, ".t3/userdata/settings.json");
    writeJson(settings, { providerInstances: { ...wired(user), antigravity: { driver: "antigravity", enabled: true } } });
    const run = (command) => {
      const r = spawnSync(join(bin, "node"), [join(repoRoot, "tools/install.mjs"), command, "--source", repoRoot, "--json"], {
        cwd: user,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user },
        encoding: "utf8",
      });
      return JSON.parse(r.stdout);
    };
    const profile = antigravityProfile(settings, "antigravity");
    const row = (report) => report.homes.find((h) => h.harness === "antigravity");
    const first = run("install");
    expect(row(first)).toMatchObject({ dir: profile, steps: [`installed ${shipped}`] });
    expect(row(first).checks.every((c) => c.ok)).toBe(true);
    expect(JSON.parse(readFileSync(join(profile, "config/plugins/t3-pstack/hooks.json"), "utf8"))).toEqual(SH_HOOK);
    expect(row(run("update")).steps).toEqual([]);
    expect(row(run("doctor")).checks.map((c) => c.name)).toEqual(["installed", "enabled"]);
    expect(existsSync(join(profile, "t3-pstack-models.md"))).toBe(false);
  });

  test("reinstalls a copy whose manifest is missing", () => {
    const home = antigravityHome();
    installAntigravity(home, agy);
    rmSync(join(installedAt(home), ".antigravity-plugin/plugin.json"));
    expect(doctorAntigravity(home, agy)[0]).toEqual({ name: "installed", ok: false, detail: "not installed", fix: FIX });
    expect(installAntigravity(home, agy)).toEqual([`installed ${shipped}`]);
    expect(existsSync(join(installedAt(home), ".antigravity-plugin/plugin.json"))).toBe(true);
    expect(doctorAntigravity(home, agy)[0]).toEqual({ name: "installed", ok: true, detail: shipped });
  });

  test("the installer CLI installs from a --source whose plugin is a link as a real copy without writing into that source", () => {
    const user = tmp();
    const bin = join(user, "bin");
    mkdirSync(bin);
    symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
    const settings = join(user, ".t3/userdata/settings.json");
    writeJson(settings, { providerInstances: { ...wired(user), antigravity: { driver: "antigravity", enabled: true } } });
    const plugin = join(tmp(), "pstack");
    cpSync(pluginRoot, plugin, { recursive: true });
    const source = join(tmp(), "source");
    cpSync(join(repoRoot, "tools/frozen-hooks.json"), join(source, "tools/frozen-hooks.json"));
    mkdirSync(join(source, "plugins"));
    symlinkSync(plugin, join(source, "plugins/pstack"));
    const sourceState = () => ({ ...treeState(source), ...treeState(plugin) });
    const before = sourceState();
    const sourceHooksBefore = readFileSync(join(plugin, "hooks.json"), "utf8");
    const install = () => {
      const r = spawnSync(join(bin, "node"), [join(repoRoot, "tools/install.mjs"), "install", "--source", source, "--json"], {
        cwd: user,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user },
        encoding: "utf8",
      });
      expect(r.status, "a linked plugin root must verify against the private copy").toBe(0);
      return JSON.parse(r.stdout).homes.find((h) => h.harness === "antigravity");
    };
    const target = join(antigravityProfile(settings, "antigravity"), "config/plugins/t3-pstack");
    const first = install();
    expect(first.steps).toEqual([`installed ${shipped}`]);
    expect(first.checks.every((c) => c.ok)).toBe(true);
    expect(lstatSync(target).isDirectory()).toBe(true);
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(JSON.parse(readFileSync(join(target, "hooks.json"), "utf8"))).toEqual(process.platform === "win32" ? POWERSHELL_HOOK : SH_HOOK);
    expect(readFileSync(join(plugin, "hooks.json"), "utf8")).toBe(sourceHooksBefore);
    expect(sourceState()).toEqual(before);
    expect(install().steps).toEqual([]);
    expect(sourceState()).toEqual(before);
  });

  test("leaves a dangling link at the install path alone", () => {
    const home = antigravityHome();
    mkdirSync(join(home.dir, "config/plugins"), { recursive: true });
    symlinkSync(join(tmp(), "missing"), installedAt(home));
    expect(() => installAntigravity(home, agy)).toThrow("unrecognized copy");
    expect(lstatSync(installedAt(home)).isSymbolicLink()).toBe(true);
  });
});

describe("OpenCode", () => {
  test("retires the exact global loader without touching other plugins", () => {
    const dir = join(tmp(), "opencode");
    const copy = join(dir, "t3-pstack");
    const entry = join(dir, "plugins/t3-pstack.js");
    mkdirSync(join(dir, "plugins"), { recursive: true });
    cpSync(pluginRoot, copy, { recursive: true });
    writeFileSync(entry, `export { default } from ${JSON.stringify(pathToFileURL(join(copy, "hooks/opencode.mjs")).href)};\n`);
    writeFileSync(join(dir, "plugins/mine.js"), "mine");
    expect(retireOpenCode({ dir }, agy, true)).toEqual([]);
    expect(readdirSync(join(dir, "plugins"))).toEqual(["mine.js"]);
    expect(existsSync(copy)).toBe(false);
    expect(retireOpenCode({ dir }, agy, true)).toEqual([]);
    writeFileSync(entry, "my own plugin");
    expect(retireOpenCode({ dir }, agy, true)[0].ok).toBe(false);
    expect(readFileSync(entry, "utf8")).toBe("my own plugin");
  });

  test("never replaces an unrelated config or follows a link", () => {
    const data = tmp();
    const config = join(data, "opencode.json");
    writeFileSync(config, '{"model":"mine"}');
    expect(privateOpenCode({ data, on: false, version: shipped }, true)[0].ok).toBe(false);
    expect(readFileSync(config, "utf8")).toBe('{"model":"mine"}');
    rmSync(config);
    symlinkSync(join(tmp(), "missing"), config);
    expect(() => privateOpenCode({ data, on: true, version: shipped }, true)).toThrow("unrecognized file");
  });
});

const kiroHome = (dir = join(tmp(), ".kiro")) => ({ harness: "kiro", dir, from: ["--kiro-home"], bin: "kiro-cli" });
const kiro = { pluginRoot, version: shipped, skills, hint: FIX };
const routing = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");
const entryState = (path) =>
  lstatSync(path).isSymbolicLink()
    ? { link: readlinkSync(path) }
    : Object.fromEntries(readdirSync(path, { recursive: true }).map((file) => [file, readFileSync(join(path, file), "utf8")]));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const RECORD = ".t3-pstack-install.json";

function kiroInstaller(user, providerInstances, env = {}) {
  const bin = join(user, "bin");
  mkdirSync(bin);
  symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
  writeFileSync(join(bin, "kiro-cli"), "#!/bin/sh\n", { mode: 0o755 });
  writeJson(join(user, ".t3/userdata/settings.json"), { providerInstances: { ...wired(user), ...providerInstances } });
  return (command) => {
    const r = spawnSync(join(bin, "node"), [join(repoRoot, "tools/install.mjs"), command, "--source", repoRoot, "--json"], {
      cwd: user,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user, ...env },
      encoding: "utf8",
    });
    return { status: r.status, report: JSON.parse(r.stdout) };
  };
}
const localHint = `rerun \`npx -y github:chhoumann/t3-pstack install --source ${resolve(repoRoot)}\``;

describe("Kiro", () => {
  test("read-only checks on a shared legacy install recommend one update", () => {
    const user = tmp();
    const shared = join(user, ".kiro");
    const run = kiroInstaller(user, {});
    installKiro(kiroHome(shared), kiro);
    for (const verb of ["doctor", "status"]) {
      const result = run(verb);
      const failures = result.report.homes.find((h) => h.dir === shared).checks.filter((c) => !c.ok);
      expect(failures.length, "each owned Kiro link demanded manual cleanup").toBe(1);
      expect(failures[0].fix).toContain("update");
      expect(existsSync(join(shared, "skills/how"))).toBe(true);
    }
    expect(run("update").status).toBe(0);
    expect(existsSync(join(shared, "skills/how"))).toBe(false);
  });

  test.each(["existing", "dangling"])("%s standalone alias cannot serve as a private Kiro home", (kind) => {
    const user = tmp();
    const dir = join(user, ".local/share/t3-pstack/kiro/work");
    const run = kiroInstaller(user, { work: { driver: "kiro", environment: [{ name: "KIRO_HOME", value: dir }] } });
    if (kind === "existing") mkdirSync(dir, { recursive: true });
    symlinkSync(dir, join(user, ".kiro"));
    const result = run("update");
    expect(result.status, "a standalone alias silently undid private Kiro setup").toBe(1);
    expect(result.report.settings.checks.some((c) => c.fix?.includes(".kiro"))).toBe(true);
    expect(existsSync(join(dir, "skills/how"))).toBe(false);
  });

  test("a shared Kiro home loses only installer links and generated hooks", () => {
    const user = tmp();
    const shared = join(user, ".kiro");
    const run = kiroInstaller(user, { work: { driver: "kiro" } });
    installKiro(kiroHome(shared), kiro);
    mkdirSync(join(shared, "skills/mine"));
    const result = run("update");
    expect(existsSync(join(shared, "skills/how")), "Kiro still lists pstack outside T3").toBe(false);
    expect(existsSync(join(shared, "hooks/t3-pstack.json"))).toBe(false);
    expect(existsSync(join(shared, "skills/mine"))).toBe(true);
    expect(result.status).toBe(1);
    expect(result.report.settings.checks.map((c) => c.fix).join()).toContain("KIRO_HOME=" + join(user, ".local/share/t3-pstack/kiro/work"));
  });

  test("copies the plugin into the home, links each skill into the copy, writes the hook file, and a second run changes nothing", () => {
    const home = kiroHome();
    const root = join(home.dir, "t3-pstack");
    const hooks = join(home.dir, "hooks/t3-pstack.json");
    expect(installKiro(home, kiro)).toEqual([`installed ${shipped}`, "linked 2 skills", `wrote ${hooks}`]);
    expect(mode(home.dir)).toBe(0o700);
    for (const name of skills.keys()) {
      expect(readlinkSync(join(home.dir, "skills", name))).toBe(join(root, "skills", name));
      expect(readFileSync(join(home.dir, "skills", name, "SKILL.md"), "utf8")).toBe(SKILL(name));
    }
    const command = `sh '${root}/hooks/session-start.sh' kiro '${root}'`;
    expect(JSON.parse(readFileSync(hooks, "utf8"))).toEqual({
      version: "v1",
      hooks: ["SessionStart", "PostCompact"].map((trigger) => ({ name: "t3-pstack", trigger, timeout: 10, action: { type: "command", command } })),
    });
    expect(installKiro(home, kiro)).toEqual([]);
    expect(doctorKiro(home, kiro)).toEqual([
      { name: "installed", ok: true, detail: shipped },
      { name: "skills", ok: true, detail: "2 linked" },
      { name: "hook", ok: true, detail: hooks },
    ]);
  });

  test("leaves each entry of a skill's name it did not make as it was, links the other skills, and doctor fails it with its kind and fix", () => {
    const other = join(tmp(), "checkout/plugins/pstack/skills/how");
    cpSync(join(pluginRoot, "skills/how"), other, { recursive: true });
    const own = (path) => {
      mkdirSync(path);
      writeFileSync(join(path, "SKILL.md"), "---\nname: how\ndescription: My own notes on how things work.\n---\n");
    };
    for (const [make, kind, fix] of [
      [own, "your own skill", "rename your skill"],
      [(path) => cpSync(join(pluginRoot, "skills/how"), path, { recursive: true }), "a plain copy of t3-pstack's skill", "delete the copy"],
      [(path) => symlinkSync(other, path), `a link into another checkout, ${other}`, "remove the link"],
    ]) {
      const home = kiroHome();
      const path = join(home.dir, "skills/how");
      mkdirSync(join(home.dir, "skills"), { recursive: true });
      make(path);
      const before = entryState(path);
      expect(installKiro(home, kiro)).toContain("linked 1 skill");
      expect(entryState(path)).toEqual(before);
      expect(readlinkSync(join(home.dir, "skills/why"))).toBe(join(home.dir, "t3-pstack/skills/why"));
      expect(doctorKiro(home, kiro).filter((c) => !c.ok)).toEqual([
        { name: "skill how", ok: false, detail: `${path} is ${kind}, so t3-pstack's how cannot load`, fix: `${fix}, then ${FIX}` },
      ]);
    }
  });

  test("unlinks a skill the release dropped, and repoints a link at the wrong target", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const root = join(home.dir, "t3-pstack/skills");
    symlinkSync(join(root, "retired"), join(home.dir, "skills/retired"));
    rmSync(join(home.dir, "skills/how"));
    symlinkSync(join(root, "why"), join(home.dir, "skills/how"));
    expect(doctorKiro(home, kiro)[1]).toEqual({
      name: "skills",
      ok: false,
      detail: "linked to the wrong target: how; linked but dropped from this release: retired",
      fix: FIX,
    });
    expect(installKiro(home, kiro)).toEqual(["repointed how at the copy", "unlinked retired, which this release dropped"]);
    expect(readdirSync(join(home.dir, "skills")).sort()).toEqual(["how", "why"]);
    expect(readlinkSync(join(home.dir, "skills/how"))).toBe(join(root, "how"));
    expect(doctorKiro(home, kiro).every((c) => c.ok)).toBe(true);
  });

  test("installs the same links and hooks file into a home reached through a symlink as through its real path", () => {
    const real = kiroHome();
    mkdirSync(real.dir);
    const alias = kiroHome(join(tmp(), "kiro-alias"));
    symlinkSync(real.dir, alias.dir);
    installKiro(alias, kiro);
    expect(installKiro(real, kiro)).toEqual([]);
    for (const home of [alias, real]) expect(doctorKiro(home, kiro).every((c) => c.ok)).toBe(true);
  });

  test("leaves a hand-written hooks file that differs, and doctor fails it as not the installer's", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const path = join(home.dir, "hooks/t3-pstack.json");
    const mine = readFileSync(path, "utf8").replace("PostCompact", "SessionEnd");
    writeFileSync(path, mine);
    expect(doctorKiro(home, kiro).at(-1)).toEqual({ name: "hook", ok: false, detail: `${path} is not a file the installer wrote`, fix: `move or delete it, then ${FIX}` });
    expect(installKiro(home, kiro)).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(mine);
  });

  test("leaves a hooks file that links to a file of the user's, and doctor fails it as not the installer's", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const target = join(tmp(), "mine.json");
    writeFileSync(target, '{"mine":true}\n');
    const path = join(home.dir, "hooks/t3-pstack.json");
    rmSync(path);
    symlinkSync(target, path);
    expect(installKiro(home, kiro)).toEqual([]);
    expect(readlinkSync(path)).toBe(target);
    expect(readFileSync(target)).toEqual(Buffer.from('{"mine":true}\n'));
    expect(doctorKiro(home, kiro).at(-1)).toEqual({ name: "hook", ok: false, detail: `${path} is not a file the installer wrote`, fix: `move or delete it, then ${FIX}` });
  });

  test("rewrites the hooks file an earlier release wrote, which that release's record names", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const path = join(home.dir, "hooks/t3-pstack.json");
    const current = readFileSync(path, "utf8");
    const older = current.replace("PostCompact", "SessionEnd");
    writeFileSync(path, older);
    const record = join(home.dir, "t3-pstack", RECORD);
    writeJson(record, { ...JSON.parse(readFileSync(record, "utf8")), version: "2.6.0-rc.1", hooks: sha256(older) });
    expect(installKiro(home, kiro)).toEqual([`updated 2.6.0-rc.1 to ${shipped}`, `rewrote ${path}, which had changed`]);
    expect(readFileSync(path, "utf8")).toBe(current);
    expect(doctorKiro(home, kiro).every((c) => c.ok)).toBe(true);
  });

  test("leaves a clone at the copy's path whole, links and hooks nothing into it, and doctor fails it by name", () => {
    const home = kiroHome();
    const clone = join(home.dir, "t3-pstack");
    mkdirSync(join(clone, ".git"), { recursive: true });
    writeFileSync(join(clone, ".git/HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(clone, "README.md"), "# my t3-pstack checkout\n");
    expect(installKiro(home, kiro)).toEqual([]);
    expect(readFileSync(join(clone, ".git/HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    expect(readFileSync(join(clone, "README.md"), "utf8")).toBe("# my t3-pstack checkout\n");
    expect(readdirSync(home.dir)).toEqual(["t3-pstack"]);
    expect(doctorKiro(home, kiro)).toEqual([
      {
        name: "installed",
        ok: false,
        detail: `${clone} is not t3-pstack's copy, since it has no ${RECORD} from the installer`,
        fix: `move ${clone} out of the way, then ${FIX}`,
      },
    ]);
  });

  test("leaves a hand copy of an earlier release whole, its personal file included, and doctor fails it by name", () => {
    const home = kiroHome();
    const copy = join(home.dir, "t3-pstack");
    cpSync(pluginRoot, copy, { recursive: true });
    writeJson(join(copy, ".claude-plugin/plugin.json"), { name: "t3-pstack", version: "2.4.0" });
    writeFileSync(join(copy, "my-notes.md"), "personal\n");
    const before = treeState(copy);
    expect(installKiro(home, kiro)).toEqual([]);
    expect(treeState(copy)).toEqual(before);
    expect(readdirSync(home.dir)).toEqual(["t3-pstack"]);
    expect(doctorKiro(home, kiro)).toEqual([
      {
        name: "installed",
        ok: false,
        detail: `${copy} is not t3-pstack's copy, since it has no ${RECORD} from the installer`,
        fix: `move ${copy} out of the way, then ${FIX}`,
      },
    ]);
  });

  test("leaves its own copy of an earlier release that holds a file it did not put there, and doctor names the file", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const copy = join(home.dir, "t3-pstack");
    for (const file of [RECORD, ".claude-plugin/plugin.json"]) {
      writeJson(join(copy, file), { ...JSON.parse(readFileSync(join(copy, file), "utf8")), version: "2.6.0-rc.1" });
    }
    writeFileSync(join(copy, "my-notes.md"), "personal\n");
    const before = treeState(copy);
    expect(installKiro(home, kiro)).toEqual([]);
    expect(treeState(copy)).toEqual(before);
    expect(doctorKiro(home, kiro)).toEqual([
      {
        name: "installed",
        ok: false,
        detail: `${copy} holds files the installer did not put there: my-notes.md`,
        fix: `move or delete them, then ${FIX}`,
      },
    ]);
  });

  test("reinstalls its own copy that lost its manifest, and doctor fails it until then", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const copy = join(home.dir, "t3-pstack");
    rmSync(join(copy, ".claude-plugin/plugin.json"));
    expect(doctorKiro(home, kiro)[0]).toEqual({ name: "installed", ok: false, detail: `${shipped}, but its files at ${copy} are missing or changed`, fix: FIX });
    expect(installKiro(home, kiro)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
    expect(existsSync(join(copy, ".claude-plugin/plugin.json"))).toBe(true);
    expect(doctorKiro(home, kiro).every((c) => c.ok)).toBe(true);
  });

  test.each(["source", "installed copy"])("reinstalls at the same version when a file no hook reads changes in the %s", (changed) => {
    for (const file of NON_HOOK_FILES) {
      const home = kiroHome();
      const copy = join(home.dir, "t3-pstack");
      const context = { ...kiro, pluginRoot: editablePluginCopy() };
      installKiro(home, context);
      writeFileSync(join(changed === "source" ? context.pluginRoot : copy, file), "changed\n");
      expect(doctorKiro(home, context)[0]).toEqual({ name: "installed", ok: false, detail: `${shipped}, but its files at ${copy} are missing or changed`, fix: FIX });
      expect(installKiro(home, context)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
      expect(readFileSync(join(copy, file))).toEqual(readFileSync(join(context.pluginRoot, file)));
      expect(installKiro(home, context)).toEqual([]);
      expect(doctorKiro(home, context).every((c) => c.ok)).toBe(true);
    }
  });

  test("replaces a plugin file that became a link, and leaves the link's target alone", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const copy = join(home.dir, "t3-pstack");
    const path = join(copy, "agents/poteto-agent.md");
    const text = readFileSync(path, "utf8");
    const target = join(tmp(), "target.md");
    writeFileSync(target, text);
    rmSync(path);
    symlinkSync(target, path);
    expect(doctorKiro(home, kiro)[0]).toEqual({ name: "installed", ok: false, detail: `${shipped}, but its files at ${copy} are missing or changed`, fix: FIX });
    expect(installKiro(home, kiro)).toEqual([`reinstalled ${shipped}, whose files were missing or changed`]);
    expect(lstatSync(path).isFile()).toBe(true);
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(readFileSync(target, "utf8")).toBe(text);
    expect(installKiro(home, kiro)).toEqual([]);
    expect(doctorKiro(home, kiro).every((c) => c.ok)).toBe(true);
  });

  test("leaves its own copy whole when it holds a user's file and link, even where a plugin file changed at the same version", () => {
    const home = kiroHome();
    installKiro(home, kiro);
    const copy = join(home.dir, "t3-pstack");
    writeFileSync(join(copy, "agents/poteto-agent.md"), "changed\n");
    writeFileSync(join(copy, "my-notes.md"), "personal\n");
    symlinkSync(join(copy, "my-notes.md"), join(copy, "skills/my-link.md"));
    const before = treeState(copy);
    expect(installKiro(home, kiro)).toEqual([]);
    expect(treeState(copy)).toEqual(before);
    const [installed, ...others] = doctorKiro(home, kiro);
    expect(others).toEqual([]);
    expect(installed).toMatchObject({ name: "installed", ok: false, fix: `move or delete them, then ${FIX}` });
    expect(installed.detail).toContain(`${copy} holds files the installer did not put there`);
    for (const file of ["my-notes.md", join("skills", "my-link.md")]) expect(installed.detail).toContain(file);
  });

  test("the hook file's commands route from a home whose path holds a space and a quote", () => {
    const home = kiroHome(join(tmp(), "it's a home"));
    installKiro(home, kiro);
    const { hooks } = JSON.parse(readFileSync(join(home.dir, "hooks/t3-pstack.json"), "utf8"));
    for (const { action } of hooks) {
      const r = spawnSync("sh", ["-c", action.command], { cwd: tmp(), env: { PATH: process.env.PATH, HOME: tmp(), ...t3Env.kiro }, encoding: "utf8" });
      expect({ status: r.status, stderr: r.stderr, routed: r.stdout.startsWith(routing) }).toEqual({ status: 0, stderr: "", routed: true });
      expect(r.stdout).toContain(`\`<plugin root>\` is \`${join(home.dir, "t3-pstack")}\``);
    }
  });

  test("equivalent absolute KIRO_HOME paths keep the private skills and hook", () => {
    const user = tmp();
    const dir = join(user, ".local/share/t3-pstack/kiro/work");
    const instance = (value) => ({ work: { driver: "kiro", environment: [{ name: "KIRO_HOME", value }] } });
    const run = kiroInstaller(user, instance(dir));
    expect(run("install").status).toBe(0);
    for (const value of [dir + "/", " " + dir + " ", dir + "/../work"]) {
      writeJson(join(user, ".t3/userdata/settings.json"), { providerInstances: { ...wired(user), ...instance(value) } });
      const result = run("update");
      expect(existsSync(join(dir, "skills/how")), "update removed a private Kiro skill for " + value).toBe(true);
      expect(existsSync(join(dir, "hooks/t3-pstack.json"))).toBe(true);
      expect(result.status).toBe(0);
    }
  });

  test("installs only in the private instance directory, and preserves unrelated skills across toggles", () => {
    const user = tmp();
    const dir = join(user, ".local/share/t3-pstack/kiro/work");
    const run = kiroInstaller(user, { work: { driver: "kiro", environment: [{ name: "KIRO_HOME", value: dir }] } });
    expect(run("install").status).toBe(0);
    const link = join(dir, "skills/how");
    expect(existsSync(link)).toBe(true);
    mkdirSync(join(dir, "skills/mine"));
    expect(run("disable").status).toBe(0);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(dir, "hooks/t3-pstack.json"))).toBe(false);
    expect(existsSync(join(dir, "skills/mine"))).toBe(true);
    expect(run("enable").status).toBe(0);
    expect(existsSync(link)).toBe(true);
    expect(run("doctor").status).toBe(0);
    expect(existsSync(join(user, ".kiro/skills"))).toBe(false);
  });

  test("the installer CLI installs from a --source whose plugin is a link without writing into that source, and a second run changes nothing", () => {
    const user = tmp();
    const bin = join(user, "bin");
    mkdirSync(bin);
    symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
    writeFileSync(join(bin, "kiro-cli"), "#!/bin/sh\n", { mode: 0o755 });
    writeJson(join(user, ".t3/userdata/settings.json"), { providerInstances: { ...wired(user), work: { driver: "kiro", environment: [{ name: "KIRO_HOME", value: join(user, ".local/share/t3-pstack/kiro/work") }] } } });
    const plugin = join(tmp(), "pstack");
    cpSync(pluginRoot, plugin, { recursive: true });
    const source = join(tmp(), "source");
    cpSync(join(repoRoot, "tools/frozen-hooks.json"), join(source, "tools/frozen-hooks.json"));
    mkdirSync(join(source, "plugins"));
    symlinkSync(plugin, join(source, "plugins/pstack"));
    const sourceState = () => ({ ...treeState(source), ...treeState(plugin) });
    const before = sourceState();
    const install = () => {
      const r = spawnSync(join(bin, "node"), [join(repoRoot, "tools/install.mjs"), "install", "--source", source, "--json"], {
        cwd: user,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user },
        encoding: "utf8",
      });
      return JSON.parse(r.stdout).homes.find((h) => h.harness === "kiro").steps;
    };
    expect(install()).toContain(`installed ${shipped}`);
    expect(sourceState()).toEqual(before);
    expect(install()).toEqual([]);
    expect(sourceState()).toEqual(before);
  });

  test("the installer CLI rewrites an earlier release's hooks file after an update that stopped before rewriting it", () => {
    const user = tmp();
    const bin = join(user, "bin");
    mkdirSync(bin);
    symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
    writeFileSync(join(bin, "kiro-cli"), "#!/bin/sh\n", { mode: 0o755 });
    writeJson(join(user, ".t3/userdata/settings.json"), { providerInstances: { ...wired(user), work: { driver: "kiro", environment: [{ name: "KIRO_HOME", value: join(user, ".local/share/t3-pstack/kiro/work") }] } } });
    // An earlier release: its own installer, whose hooks file differs, at an earlier version.
    const earlier = tmp();
    for (const path of ["tools", "plugins"]) cpSync(join(repoRoot, path), join(earlier, path), { recursive: true, filter: (src) => !src.includes("node_modules") });
    const edit = (file, from, to) => writeFileSync(join(earlier, file), readFileSync(join(earlier, file), "utf8").replace(from, to));
    edit("tools/install/kiro.mjs", "timeout: 10,", "timeout: 5,");
    edit("plugins/pstack/.claude-plugin/plugin.json", `"version": "${shipped}"`, '"version": "2.6.0-rc.1"');
    const install = (root) => {
      const r = spawnSync(join(bin, "node"), [join(root, "tools/install.mjs"), "install", "--source", root, "--json"], {
        cwd: user,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user },
        encoding: "utf8",
      });
      return JSON.parse(r.stdout).homes.find((h) => h.harness === "kiro").steps;
    };
    const hooks = join(user, ".local/share/t3-pstack/kiro/work/hooks/t3-pstack.json");
    expect(install(earlier)).toContain("installed 2.6.0-rc.1");
    const older = readFileSync(hooks, "utf8");
    expect(install(repoRoot)).toEqual([`updated 2.6.0-rc.1 to ${shipped}`, `rewrote ${hooks}, which had changed`]);
    const current = readFileSync(hooks, "utf8");
    writeFileSync(hooks, older);
    expect(install(repoRoot)).toEqual([`rewrote ${hooks}, which had changed`]);
    expect(readFileSync(hooks, "utf8")).toBe(current);
  });

  test.each(["relative", "inherited", "secret", "shared", "linked"])("does not install into a %s home", (kind) => {
    const user = tmp();
    const dir = join(user, ".local/share/t3-pstack/kiro/work");
    const shell = join(user, "kiro-shell");
    if (kind === "linked") {
      mkdirSync(shell);
      mkdirSync(join(dir, ".."), { recursive: true });
      symlinkSync(shell, dir);
    }
    const value = kind === "relative" ? "~/kiro" : kind === "shared" ? shell : dir;
    const variable = { name: "KIRO_HOME", value, valueRedacted: kind === "secret" };
    const instance = { driver: "kiro", environment: kind === "inherited" ? [] : [variable] };
    const run = kiroInstaller(user, { work: instance }, { KIRO_HOME: shell });
    const { status, report } = run("install");
    expect(status).toBe(1);
    expect(report.settings.checks.map((c) => c.fix).join()).toContain("KIRO_HOME=" + dir);
    for (const root of [dir, shell, join(user, ".kiro")]) expect(existsSync(join(root, "skills"))).toBe(false);
  });
});

// npx installs `github:<owner>/<repo>` at <cache>/_npx/<hash>/node_modules/t3-pstack
// and records the spec in the package.json two levels up.
describe("npxOrigin", () => {
  const npxCache = (spec) => {
    const dir = tmp();
    const root = join(dir, "node_modules/t3-pstack");
    mkdirSync(root, { recursive: true });
    if (spec !== undefined) writeJson(join(dir, "package.json"), { dependencies: { "t3-pstack": spec }, _npx: { packages: [spec] } });
    return root;
  };

  test("names the GitHub repository npx fetched, with or without a ref", () => {
    expect(npxOrigin(npxCache("github:p4cs-974/t3-pstack"))).toBe("p4cs-974/t3-pstack");
    expect(npxOrigin(npxCache("github:p4cs-974/t3-pstack#v2.5.0"))).toBe("p4cs-974/t3-pstack");
    expect(npxOrigin(npxCache("chhoumann/t3-pstack"))).toBe("chhoumann/t3-pstack");
  });

  test("names nothing for a checkout, a registry spec, or a cache without a record", () => {
    expect(npxOrigin(repoRoot)).toBeUndefined();
    expect(npxOrigin(npxCache("^2.4.0"))).toBeUndefined();
    expect(npxOrigin(npxCache("git+https://example.com/x/t3-pstack.git"))).toBeUndefined();
    expect(npxOrigin(npxCache(undefined))).toBeUndefined();
  });

  test("a fork's installer defaults --source to that fork", () => {
    const user = tmp();
    const bin = join(user, "bin");
    mkdirSync(bin);
    symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
    const root = npxCache("github:someone/t3-pstack");
    for (const path of ["tools", "plugins"]) cpSync(join(repoRoot, path), join(root, path), { recursive: true });
    const r = spawnSync(join(bin, "node"), [join(root, "tools/install.mjs"), "doctor", "--json"], {
      cwd: user,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user },
      encoding: "utf8",
    });
    expect(JSON.parse(r.stdout).source).toBe("someone/t3-pstack");
  });

  test("a fork's installer run with another --source trusts no marketplace from that fork", () => {
    const user = tmp();
    const bin = join(user, "bin");
    mkdirSync(bin);
    symlinkSync(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim(), join(bin, "node"));
    const claude = fakeClaude();
    symlinkSync(claude.bin, join(bin, "claude"));
    writeJson(join(user, ".claude/settings.json"), {
      extraKnownMarketplaces: { "t3-pstack": { source: { source: "github", repo: "someone/t3-pstack" } } },
    });
    const root = npxCache("github:someone/t3-pstack");
    for (const path of ["tools", "plugins"]) cpSync(join(repoRoot, path), join(root, path), { recursive: true });
    const r = spawnSync(join(bin, "node"), [join(root, "tools/install.mjs"), "update", "--source", "chhoumann/t3-pstack", "--json"], {
      cwd: user,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: user },
      encoding: "utf8",
    });
    expect(claude.calls()).toEqual([]);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).homes.find((h) => h.harness === "claude").checks[0]).toMatchObject({
      name: "marketplace",
      ok: false,
      detail: "someone/t3-pstack, which is neither chhoumann/t3-pstack nor --source",
    });
  });
});
