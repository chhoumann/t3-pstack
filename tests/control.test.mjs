import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { antigravityProfile } from "../tools/install/homes.mjs";

import { wired } from "./launch-fixture.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const node = spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim();
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(extra = {}) {
  const home = mkdtempSync(join(tmpdir(), "control-"));
  roots.push(home);
  const path = (...parts) => join(home, ...parts);
  const bin = path(".local/bin");
  const data = path(".local/share/t3-pstack");
  const settings = path(".t3/userdata/settings.json");
  mkdirSync(bin, { recursive: true });
  mkdirSync(path(".t3/userdata"), { recursive: true });
  writeFileSync(settings, JSON.stringify({ providerInstances: { ...wired(home), agy: { driver: "antigravity" } } }));
  const run = (...args) => spawnSync(node, args, { cwd: home, encoding: "utf8", env: { HOME: home, PATH: bin, ...extra } });
  const install = (command, ...args) => run(join(repo, "tools/install.mjs"), command, "--source", repo, ...args);
  return { path, data, settings, install };
}

for (const [name, part] of [["CLAUDE_CODE_PLUGIN_DIRS", "plugin"], ["OPENCODE_CONFIG", "opencode.json"]]) {
  test(`standalone ${name} cannot reach the T3 plugin through an alias`, () => {
    const env = {};
    const { install, path, data } = fixture(env);
    symlinkSync(data, path("alias"), "dir");
    env[name] = path("alias", part);
    for (const verb of ["update", "doctor", "status"]) {
      const result = install(verb);
      expect(result.status, verb + " missed the " + name + " alias").toBe(1);
      expect(result.stdout).toContain(name + " includes the T3 plugin");
    }
  });
}

test("disable survives update without a receipt, dispatcher or installer copy", () => {
  const { install, path, data, settings } = fixture();
  const active = join(antigravityProfile(settings, "agy"), "config/plugins/t3-pstack");
  expect(install("install").status).toBe(0);
  expect(existsSync(active)).toBe(true);
  for (const verb of ["disable", "disable", "update", "status", "doctor"]) {
    const result = install(verb);
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toContain("T3 off");
    expect(existsSync(active)).toBe(false);
  }
  expect(existsSync(path(".local/bin/pstack")), "installer wrote a dispatcher").toBe(false);
  expect(existsSync(join(data, "receipt.json"))).toBe(false);
  expect(existsSync(join(data, "installer"))).toBe(false);
  expect(readFileSync(join(data, "off"), "utf8")).toBe("");
  expect(install("enable").status).toBe(0);
  expect(existsSync(active)).toBe(true);
  expect(existsSync(join(data, "off"))).toBe(false);
});

test("a removed instance is not remembered or recreated", () => {
  const { install, settings, path } = fixture();
  const profile = antigravityProfile(settings, "agy");
  expect(install("install").status).toBe(0);
  rmSync(profile, { recursive: true });
  writeFileSync(settings, JSON.stringify({ providerInstances: wired(path()) }));
  expect(install("update").status).toBe(0);
  expect(existsSync(profile), "update resurrected a removed instance").toBe(false);
});

test("update and doctor identify missing launch settings without editing T3 or exposing secrets", () => {
  const { install, settings, data, path } = fixture();
  symlinkSync(node, path(".local/bin/claude"));
  const original = JSON.stringify({ providerInstances: {
    pool: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CODE_PLUGIN_DIRS", sensitive: true, value: "private" }] },
    work: { driver: "codex", config: { launchArgs: "--other=hidden" } },
    disabled: { driver: "codex", enabled: false },
  } });
  writeFileSync(settings, original);
  for (const command of ["update", "doctor", "status"]) {
    const result = install(command);
    expect(result.stdout, "missing provider arguments must end in setup needed").toContain("setup needed");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("work");
    expect(result.stdout).toContain("pool");
    expect(result.stdout).toContain("disabled");
    expect(result.stdout).toContain("-c plugins.t3-pstack@t3-pstack.enabled=true");
    expect(result.stdout).toContain("CLAUDE_CODE_PLUGIN_DIRS=" + join(data, "plugin"));
    expect(result.stdout).not.toContain("hidden");
    expect(result.stdout).not.toContain("private");
    expect(readFileSync(settings, "utf8")).toBe(original);
  }
  expect(install("disable").status).toBe(0);
  expect(install("doctor").status).toBe(0);
});

test("repeated updates never promote a cleanup-only Kiro home", () => {
  const { install, path } = fixture();
  mkdirSync(path(".kiro"));
  symlinkSync(node, path(".local/bin/kiro-cli"));
  for (const command of ["install", "update"]) {
    expect(install(command).status).toBe(0);
    expect(existsSync(path(".kiro/skills/poteto-mode")), "update installed into a shared Kiro home").toBe(false);
  }
});

test("update removes the generated global Antigravity copy and leaves other plugins intact", () => {
  const { install, path, settings } = fixture();
  expect(install("install").status).toBe(0);
  const old = path(".gemini/config/plugins/t3-pstack");
  cpSync(join(antigravityProfile(settings, "agy"), "config/plugins/t3-pstack"), old, { recursive: true });
  writeFileSync(path(".gemini/config/plugins/notes"), "mine");
  expect(install("update").status).toBe(0);
  expect(existsSync(old), "the old global Antigravity copy is still discoverable").toBe(false);
  expect(readFileSync(path(".gemini/config/plugins/notes"), "utf8")).toBe("mine");
});

test("shared OpenCode servers and existing overlays need explicit setup", () => {
  const { install, settings, path } = fixture();
  symlinkSync(node, path(".local/bin/opencode"));
  const existing = path("settings.json");
  writeFileSync(existing, '{"model":"custom"}');
  writeFileSync(settings, JSON.stringify({ providerInstances: {
    shared: { driver: "opencode", config: { serverUrl: "https://private.example" } },
    own: { driver: "opencode", environment: [{ name: "OPENCODE_CONFIG", value: existing }] },
  } }));
  const result = install("update");
  expect(result.stdout, "external servers cannot be scoped by a client").toContain("dedicated");
  expect(result.stdout).toContain("OPENCODE_CONFIG=");
  expect(result.stdout).not.toContain("private.example");
  expect(result.status).toBe(1);
  expect(readFileSync(existing, "utf8")).toBe('{"model":"custom"}');
});

test("off reports plain skills outside the installer without deleting them", () => {
  const { install, path } = fixture();
  expect(install("install").status).toBe(0);
  for (const root of [".agents", ".kiro", ".gemini/config"]) {
    cpSync(join(repo, "plugins/pstack/skills/poteto-mode"), path(root, "skills/poteto-mode"), { recursive: true });
  }
  const result = install("disable");
  for (const root of [".agents", ".kiro", ".gemini/config"]) {
    const file = path(root, "skills/poteto-mode");
    expect(result.stdout, "plain pstack skill remains discoverable").toContain(file);
    expect(existsSync(join(file, "SKILL.md"))).toBe(true);
  }
  expect(result.status).toBe(1);
});

test("a private plugin with extra user files survives update", () => {
  const { install, data } = fixture();
  expect(install("install").status).toBe(0);
  const mine = join(data, "plugin/notes");
  writeFileSync(mine, "mine");
  const result = install("update");
  expect(result.stdout).toContain("saved unrecognized files");
  const saved = readdirSync(data, { recursive: true }).find((name) => name.endsWith("/notes"));
  expect(readFileSync(join(data, saved), "utf8")).toBe("mine");
  expect(result.status).toBe(0);
});

test.each(["missing", "empty"])("%s provider settings cannot silently pass setup", (state) => {
  const { install, settings, data, path } = fixture();
  symlinkSync(node, path(".local/bin/claude"));
  if (state === "missing") rmSync(settings);
  else writeFileSync(settings, "{}");
  for (const command of ["update", "doctor"]) {
    const result = install(command);
    expect(result.stdout, "no provider settings must show setup needed").toContain("setup needed");
    expect(result.stdout).toContain("CLAUDE_CODE_PLUGIN_DIRS=" + join(data, "plugin"));
    expect(result.stdout).toContain("-c plugins.t3-pstack@t3-pstack.enabled=true");
    expect(result.stdout).toContain("OPENCODE_CONFIG=" + join(data, "opencode.json"));
    expect(result.status).toBe(1);
  }
});

test("update retires a recreated OpenCode copy without replacing earlier backups", () => {
  const { install, path } = fixture();
  const copy = path(".config/opencode/t3-pstack");
  const entry = path(".config/opencode/plugins/t3-pstack.js");
  mkdirSync(join(entry, ".."), { recursive: true });
  const hook = pathToFileURL(join(copy, "hooks/opencode.mjs"));
  for (const note of ["first", "second"]) {
    cpSync(join(repo, "plugins/pstack"), copy, { recursive: true });
    writeFileSync(join(copy, "notes"), note);
    writeFileSync(entry, `export { default } from ${JSON.stringify(hook.href)};\n`);
    const result = install("update");
    expect(result.status, "a previous retirement blocked OpenCode cleanup: " + result.stdout).toBe(0);
    expect(result.stdout).toContain("removed " + entry);
    expect(existsSync(entry)).toBe(false);
    expect(existsSync(copy)).toBe(false);
  }
  const notes = readdirSync(path(".config"), { recursive: true }).filter((file) => file.endsWith("/notes"));
  expect(notes.map((file) => readFileSync(path(".config", file), "utf8")).sort()).toEqual(["first", "second"]);
});


test("partial settings still require the built-in launches and install the default Antigravity profile", () => {
  const { install, settings, path } = fixture();
  symlinkSync(node, path(".local/bin/claude"));
  const providerInstances = { other: wired(path()).claudeAgent };
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  const result = install("update");
  expect(result.status, "a custom provider hid unwired defaults").toBe(1);
  expect(result.stdout).toContain("CLAUDE_CODE_PLUGIN_DIRS=");
  expect(result.stdout).toContain("-c plugins.t3-pstack@t3-pstack.enabled=true");
  expect(result.stdout).toContain("T3 on | setup needed");
  expect(result.stdout).toContain("OPENCODE_CONFIG=");
  expect(existsSync(join(antigravityProfile(settings, "antigravity"), "config/plugins/t3-pstack"))).toBe(true);
});

test("redacted launch variables explain how to change the Sensitive switch", () => {
  const { install, settings } = fixture();
  writeFileSync(settings, JSON.stringify({ providerInstances: {
    claudeAgent: { driver: "claudeAgent", environment: [{ name: "CLAUDE_CODE_PLUGIN_DIRS", sensitive: true, valueRedacted: true }] },
  } }));
  const result = install("update");
  expect(result.stdout).toContain("Sensitive off");
  expect(result.stdout).toContain("re-enter");
});

test("managed Codex cannot pass by supplying ignored launch arguments", () => {
  const { install, settings, path } = fixture();
  const providerInstances = wired(path());
  providerInstances.codex.config.setupMode = "managed";
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  const result = install("update");
  expect(result.stdout).toContain("managed");
  expect(result.status).toBe(1);
});

test("Codex launch checks ignore shell-only overrides", () => {
  const env = { T3CODE_CODEX_LAUNCH_ARGS: "-c plugins.t3-pstack@t3-pstack.enabled=true" };
  const { install, settings, path } = fixture(env);
  const providerInstances = wired(path());
  providerInstances.codex.config = {};
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  expect(install("update").stdout, "a shell override masked missing T3 launch arguments").toContain("-c plugins.t3-pstack@t3-pstack.enabled=true");
  env.T3CODE_CODEX_LAUNCH_ARGS = "--other";
  writeFileSync(settings, JSON.stringify({ providerInstances: wired(path()) }));
  expect(install("update").status).toBe(0);
});

test("off empties the private slot and enable recreates it from the supplied source", () => {
  const { install, data } = fixture();
  expect(install("install").status).toBe(0);
  expect(install("disable").status).toBe(0);
  expect(readdirSync(join(data, "plugin"))).toEqual([]);
  expect(existsSync(join(data, "plugin.off")), "off kept a redundant plugin").toBe(false);
  expect(install("enable").status).toBe(0);
  expect(existsSync(join(data, "plugin/skills/why/SKILL.md"))).toBe(true);
});

test("off preserves unexpected private files outside discovery", () => {
  const { install, data } = fixture();
  expect(install("install").status).toBe(0);
  writeFileSync(join(data, "plugin/notes"), "mine");
  expect(install("disable").status).toBe(0);
  const copies = readdirSync(data, { recursive: true }).filter((p) => p.endsWith("/notes"));
  expect(copies.length, "off deleted a personal file").toBe(1);
  expect(copies[0]).not.toStartWith("plugin/");
  expect(readFileSync(join(data, copies[0]), "utf8")).toBe("mine");
});

test("update reports removal of a Claude user registration", () => {
  const { install, path } = fixture();
  const id = "t3-pstack@t3-pstack";
  const dir = path(".claude/plugins");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path(".claude/settings.json"), JSON.stringify({ extraKnownMarketplaces: { "t3-pstack": {} } }));
  writeFileSync(join(dir, "installed_plugins.json"), JSON.stringify({ plugins: { [id]: [{ scope: "user" }] } }));
  writeFileSync(join(dir, "known_marketplaces.json"), JSON.stringify({ "t3-pstack": { source: { source: "directory", path: repo } } }));
  writeFileSync(path(".local/bin/claude"), [
    "#!/bin/sh",
    'case "$2" in',
    '  uninstall) echo "{}" > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json" ;;',
    '  marketplace) echo "{}" > "$CLAUDE_CONFIG_DIR/plugins/known_marketplaces.json"\n    echo "{}" > "$CLAUDE_CONFIG_DIR/settings.json" ;;',
    '  list) echo "[]" ;;',
    "esac",
  ].join("\n"), { mode: 0o755 });
  const result = install("update");
  expect(result.stdout, "source-less declaration hid the known Claude marketplace").toContain("uninstalled " + id);
  expect(result.stdout).toContain("removed the t3-pstack marketplace");
  expect(result.stdout).toContain("Restart");
  expect(result.stdout).not.toContain("Nothing to change");
  expect(result.status).toBe(0);
});

test("the installer never prints SCP credentials", () => {
  const { path } = fixture();
  const result = spawnSync(node, [join(repo, "tools/install.mjs"), "install", "--source", "user:secret@example.test:repo.git"], { env: { HOME: path(), PATH: path(".local/bin") }, encoding: "utf8" });
  expect(result.stdout + result.stderr).not.toContain("secret");
});

test("status reads a PowerShell model sheet", () => {
  const { install, path } = fixture();
  mkdirSync(path(".config/t3-pstack"), { recursive: true });
  const sheet = path(".config/t3-pstack/models.md");
  writeFileSync(sheet, Buffer.from("\ufeffsession hook: off\r\n", "utf16le"));
  expect(install("install").stdout).toContain("session hook off");
});

test("doctor diagnoses a directory at the model sheet path", () => {
  const { install, path } = fixture();
  expect(install("install").status).toBe(0);
  const sheet = path(".config/t3-pstack/models.md");
  mkdirSync(sheet, { recursive: true });
  const result = install("doctor");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("regular file");
});

test("redacted OpenCode and Kiro variables give plain text instructions", () => {
  const { install, settings, path } = fixture();
  const providerInstances = wired(path());
  for (const [driver, name] of [["opencode", "OPENCODE_CONFIG"], ["kiro", "KIRO_HOME"]]) {
    providerInstances[driver] = { driver, environment: [{ name, sensitive: true, valueRedacted: true }] };
  }
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  const result = JSON.parse(install("update", "--json").stdout);
  for (const variable of ["OPENCODE_CONFIG", "KIRO_HOME"]) {
    expect(result.settings.checks.find((c) => c.fix?.includes(variable + "=")).fix).toContain("Sensitive off");
  }
});

test("global OpenCode skills fail disable and edited shared skills warn", () => {
  const { install, path } = fixture();
  const shared = path(".agents/skills/why/SKILL.md");
  const global = path(".config/opencode/skills/why/SKILL.md");
  cpSync(join(repo, "plugins/pstack/skills/why/SKILL.md"), global);
  cpSync(global, shared);
  writeFileSync(shared, readFileSync(shared, "utf8") + "\n");
  const result = install("disable");
  expect(result.stdout).toContain(path(".config/opencode/skills/why"));
  expect(result.stdout).toContain(path(".agents/skills/why"));
  expect(result.status).toBe(1);
});

test("Antigravity preserves personal files on replacement and uses no parked plugin", () => {
  const { install, settings } = fixture();
  const profile = antigravityProfile(settings, "agy");
  const copy = join(profile, "config/plugins/t3-pstack");
  expect(install("install").status).toBe(0);
  writeFileSync(join(copy, "notes"), "mine");
  rmSync(join(copy, "hooks.json"));
  const result = install("update");
  const note = readdirSync(profile, { recursive: true }).find((name) => name.endsWith("/notes"));
  expect(note, "update deleted the user's Antigravity file").toBeDefined();
  expect(readFileSync(join(profile, note), "utf8")).toBe("mine");
  expect(result.status).toBe(0);
  expect(install("disable").status).toBe(0);
  expect(existsSync(join(profile, "config/t3-pstack.parked"))).toBe(false);
});

test("a fork's own manifest identifies its private copies", () => {
  const { path } = fixture();
  const source = path("source");
  for (const file of ["plugins/pstack", "tools/frozen-hooks.json"]) cpSync(join(repo, file), join(source, file), { recursive: true });
  const manifest = join(source, "plugins/pstack/.claude-plugin/plugin.json");
  const plugin = JSON.parse(readFileSync(manifest));
  writeFileSync(manifest, JSON.stringify({ ...plugin, repository: "https://github.com/example/t3-pstack" }));
  for (const verb of ["install", "update", "disable"]) {
    const run = spawnSync(node, [join(repo, "tools/install.mjs"), verb, "--source", source], { env: { HOME: path(), PATH: path(".local/bin") }, encoding: "utf8" });
    expect(run.status, "a fork rejected its own plugin: " + run.stdout).toBe(0);
  }
});

test("disable hints keep the source of a fork", () => {
  const { path, settings } = fixture();
  writeFileSync(settings, JSON.stringify({ providerInstances: { kiro: { driver: "kiro", environment: [{ name: "KIRO_HOME", valueRedacted: true }] } } }));
  const result = spawnSync(node, [join(repo, "tools/install.mjs"), "disable", "--source", "example/fork"], {
    env: { HOME: path(), PATH: path(".local/bin") }, encoding: "utf8",
  });
  expect(result.stdout, "the retry command switched marketplace sources").toContain("github:example/fork disable --source example/fork");
});

test("missing and disabled providers show their launch lines without failing setup", () => {
  const { install, path, settings } = fixture();
  symlinkSync(node, path(".local/bin/claude"));
  writeFileSync(settings, JSON.stringify({ providerInstances: {
    claudeAgent: wired(path()).claudeAgent,
    disabled: { driver: "claudeAgent", enabled: false },
  } }));
  for (const command of ["update", "doctor", "status"]) {
    const result = install(command);
    expect(result.status, "a disabled or unavailable CLI blocked a wired Claude user").toBe(0);
    expect(result.stdout).toContain("warn  launch: claudeAgent disabled");
    expect(result.stdout).toContain("warn  launch: codex codex");
    expect(result.stdout).toContain("CLAUDE_CODE_PLUGIN_DIRS=");
    expect(result.stdout).toContain("-c plugins.t3-pstack@t3-pstack.enabled=true");
    expect(result.stdout).not.toContain("setup needed");
  }
});

test("project activation requires a custom CLI's launch line even outside PATH", () => {
  const { install, path, settings } = fixture();
  symlinkSync(node, path("custom"));
  writeFileSync(settings, JSON.stringify({
    providerInstances: { ...wired(path()), work: { driver: "claudeAgent", enabled: false, config: { binaryPath: "~/custom" } } },
    projectSettingsOverrides: { project: { providerInstances: { work: { enabled: true } } } },
  }));
  expect(install("update").stdout).toContain("FAIL  launch: claudeAgent work");
});

test("a link in the private copy is saved without copying its target", () => {
  const { install, data, path } = fixture();
  expect(install("install").status).toBe(0);
  const note = join(data, "plugin/note");
  writeFileSync(path("mine"), "personal");
  symlinkSync(path("mine"), note);
  const result = install("update");
  expect(result.status, "a symlink makes every update fail").toBe(0);
  expect(existsSync(note)).toBe(false);
  const saved = readdirSync(data).find((name) => name.startsWith("t3-pstack.saved-"));
  expect(readlinkSync(join(data, saved, "note"))).toBe(path("mine"));
  expect(readFileSync(path("mine"), "utf8")).toBe("personal");
  expect(install("doctor").status).toBe(0);
});

// Node's cpSync throws on such a link and Bun's does not, so this runs the installer on Node.
test("a link to a missing target in a copy is saved, and does not block update", () => {
  const { install, data, settings } = fixture();
  const config = join(antigravityProfile(settings, "agy"), "config");
  expect(install("install").status).toBe(0);
  const copies = [[join(data, "plugin"), data], [join(config, "plugins/t3-pstack"), config]];
  for (const [copy] of copies) symlinkSync("missing", join(copy, "note"));
  const result = install("update");
  expect(result.status, `a broken link blocked update\n${result.stdout}`).toBe(0);
  for (const [copy, backups] of copies) {
    expect(lstatSync(join(copy, "note"), { throwIfNoEntry: false })).toBeUndefined();
    const saved = readdirSync(backups).find((name) => name.startsWith("t3-pstack.saved-"));
    expect(readlinkSync(join(backups, saved, "note"))).toBe("missing");
  }
  expect(install("doctor").status).toBe(0);
});

test.each(["directory", "link"])("disable leaves an Antigravity copy whose hooks.json is a %s for review", (kind) => {
  const { install, path, settings } = fixture();
  const copy = join(antigravityProfile(settings, "agy"), "config/plugins/t3-pstack");
  expect(install("install").status).toBe(0);
  const hooks = join(copy, "hooks.json");
  cpSync(hooks, path("hooks.json"));
  rmSync(hooks);
  if (kind === "link") symlinkSync(path("hooks.json"), hooks);
  else mkdirSync(hooks);
  const result = install("disable");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain(`${copy} has unknown ownership`);
  expect(existsSync(hooks)).toBe(true);
});

test("status explains when the private copy changed", () => {
  const { install, data } = fixture();
  expect(install("install").status).toBe(0);
  writeFileSync(join(data, "plugin/note"), "mine");
  expect(install("status").stdout, "stale Claude copy lacks a reason").toContain("outdated or changed");
});

test("doctor detects a missing Claude slot while off", () => {
  const { install, data } = fixture();
  expect(install("disable").status).toBe(0);
  rmSync(join(data, "plugin"), { recursive: true });
  expect(install("doctor").status, "Claude would report a missing plugin path").toBe(1);
  expect(install("disable").status).toBe(0);
  expect(readdirSync(join(data, "plugin"))).toEqual([]);
});

test("sensitive provider homes cannot silently pass when a value is present", () => {
  const { install, path, settings } = fixture();
  const providerInstances = wired(path());
  providerInstances.codex.environment = [{ name: "CODEX_HOME", sensitive: true, value: path("private-home") }];
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  const result = install("disable");
  expect(result.status, "a sensitive home escaped retirement without failing").toBe(1);
  expect(result.stdout).toContain("Sensitive off");
  expect(result.stdout).not.toContain("private-home");
});

test("null settings produce actionable lines", () => {
  const { install, settings } = fixture();
  writeFileSync(settings, JSON.stringify({ providerInstances: {
    claudeAgent: { driver: "claudeAgent", environment: null, config: null },
    codex: { driver: "codex", environment: [{ name: "T3CODE_CODEX_LAUNCH_ARGS", sensitive: true }] },
  } }));
  const result = install("update");
  expect(result.stdout, "null instance fields aborted update").toContain("CLAUDE_CODE_PLUGIN_DIRS=");
});

test("Sensitive Codex arguments identify the variable to re-enter", () => {
  const { install, path, settings } = fixture();
  const providerInstances = wired(path());
  providerInstances.codex.environment = [{ name: "T3CODE_CODEX_LAUNCH_ARGS", sensitive: true }];
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  expect(install("update").stdout, "Sensitive hint omitted the argument variable").toContain("re-enter T3CODE_CODEX_LAUNCH_ARGS=-c ");
});

test.each(["index.js", "package.json"])("an unrecognized OpenCode %s never gets an active overlay", (file) => {
  const { install, data } = fixture();
  expect(install("disable").status).toBe(0);
  mkdirSync(join(data, "opencode"), { recursive: true });
  const target = join(data, "opencode", file);
  const mine = file === "index.js" ? "export default 0" : '{"main":"mine.js"}';
  writeFileSync(target, mine);
  const result = install("enable");
  expect(result.status).toBe(1);
  expect(readFileSync(target, "utf8")).toBe(mine);
  expect(JSON.parse(readFileSync(join(data, "opencode.json"))).plugin, "overlay activates unowned code").toBeUndefined();
  expect(result.stdout).toContain("move");
});

test("corrupt global Antigravity settings never block another provider or the off marker", () => {
  const { install, path, data } = fixture();
  expect(install("install").status).toBe(0);
  const file = path(".gemini/config/config.json");
  mkdirSync(join(file, ".."), { recursive: true });
  const invalid = "{ // private token\n}";
  writeFileSync(file, invalid);
  for (const verb of ["disable", "update", "status", "doctor", "enable", "install"]) {
    const result = install(verb);
    if (verb === "disable") expect(existsSync(join(data, "off")), "bad Antigravity JSON blocked the off marker").toBe(true);
    expect(result.status, verb + " aborted on Antigravity JSON").toBe(1);
    expect(result.stdout).toContain("global override");
    expect(result.stdout).toContain(file);
    expect(result.stdout).not.toContain("private token");
    const on = verb === "install" || verb === "enable";
    expect(existsSync(join(data, "off"))).toBe(!on);
    expect(existsSync(join(data, "plugin/skills/why"))).toBe(on);
    expect(readFileSync(file, "utf8")).toBe(invalid);
  }
});

test("OpenCode defaults to off until a project or the instance enables it", () => {
  const { install, path, settings } = fixture();
  symlinkSync(node, path(".local/bin/opencode"));
  const providerInstances = wired(path());
  delete providerInstances.opencode;
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  const result = install("update");
  expect(result.status, "a disabled OpenCode default blocked setup").toBe(0);
  expect(result.stdout).toContain("warn  launch: opencode opencode");
  expect(result.stdout).toContain("OPENCODE_CONFIG=");
  const projectSettingsOverrides = { p: { providerInstances: { opencode: { enabled: true } } } };
  writeFileSync(settings, JSON.stringify({ providerInstances, projectSettingsOverrides }));
  expect(install("doctor").status, "a project enabled OpenCode without its launch line").toBe(1);
  providerInstances.opencode = { driver: "opencode", enabled: true };
  writeFileSync(settings, JSON.stringify({ providerInstances }));
  expect(install("status").status).toBe(1);
});

test("disabled Kiro and external OpenCode instances still show setup lines", () => {
  const { install, path, settings } = fixture();
  symlinkSync(node, path(".local/bin/kiro-cli"));
  symlinkSync(node, path(".local/bin/opencode"));
  writeFileSync(settings, JSON.stringify({ providerInstances: {
    ...wired(path()),
    kiro: { driver: "kiro", enabled: false },
    work: { driver: "opencode", config: { enabled: false, serverUrl: "https://example.test" } },
  } }));
  const result = install("update");
  expect(result.status, "disabled providers prevented a passing update").toBe(0);
  expect(result.stdout).toContain("KIRO_HOME=");
  expect(result.stdout).toContain("OPENCODE_CONFIG=");
});

test("an edited standalone Kiro skill is reported and left intact", () => {
  const { install, path } = fixture();
  const skill = path(".kiro/skills/why/SKILL.md");
  mkdirSync(join(skill, ".."), { recursive: true });
  writeFileSync(skill, "edited");
  const result = install("disable");
  expect(result.stdout, "edited Kiro skill went undisclosed").toContain("same-name skills");
  expect(result.status).toBe(0);
  expect(readFileSync(skill, "utf8")).toBe("edited");
});

test("a stale shared copy is distinct from a broken OpenCode overlay", () => {
  const { install, data } = fixture();
  expect(install("install").status).toBe(0);
  const overlay = join(data, "opencode.json");
  const original = readFileSync(overlay, "utf8");
  writeFileSync(join(data, "plugin/notes"), "mine");
  const report = JSON.parse(install("doctor", "--json").stdout);
  expect(report.settings.checks.some((c) => c.detail.includes(overlay + " needs update")),
    "doctor prescribed an inactive overlay for a stale dependency").toBe(false);
  expect(readFileSync(overlay, "utf8")).toBe(original);
  expect(install("update").status).toBe(0);
  expect(readFileSync(overlay, "utf8")).toBe(original);
  rmSync(join(data, "plugin/.claude-plugin/plugin.json"));
  const result = install("update");
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("OpenCode requires the verified private plugin");
  expect(JSON.parse(readFileSync(overlay, "utf8")).plugin).toBeUndefined();
});

// A run that changes only HOME still inherits the way to the account's real
// folders, and T3's settings name more of them. Here `outside` stands for
// those folders, and each codex or claude that starts records the home it
// starts on.
describe("a HOME that is not the account's own", () => {
  function throwaway() {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
    roots.push(outside);
    const real = (...parts) => join(outside, ...parts);
    const named = { codex: [real("codex"), real("t3-codex")], claude: [real("claude"), real("t3-claude")], kiro: [real("kiro")] };
    const env = {
      T3CODE_HOME: real("t3"), XDG_CONFIG_HOME: real("xdg"), OPENCODE_CONFIG_DIR: real("opencode"),
      CODEX_HOME: named.codex[0], CLAUDE_CONFIG_DIR: named.claude[0], KIRO_HOME: named.kiro[0],
    };
    const { path, install } = fixture(env);
    const log = path("started");
    for (const [bin, variable] of [["codex", "CODEX_HOME"], ["claude", "CLAUDE_CONFIG_DIR"]]) {
      writeFileSync(path(".local/bin", bin), `#!/bin/sh\necho "$${variable}" >> '${log}'\nexit 1\n`, { mode: 0o755 });
    }
    for (const dir of [...Object.values(named).flat(), real("t3/userdata"), path(".codex"), path(".claude")]) mkdirSync(dir, { recursive: true });
    writeFileSync(real("t3/userdata/settings.json"), JSON.stringify({ providerInstances: {
      acct: { driver: "codex", config: { homePath: named.codex[1] } },
      pool: { driver: "claudeAgent", config: { homePath: named.claude[1] } },
    } }));
    for (const dir of [real("xdg/opencode"), real("opencode")]) {
      mkdirSync(join(dir, "plugins"), { recursive: true });
      writeFileSync(join(dir, "plugins/t3-pstack.js"), `export { default } from ${JSON.stringify(pathToFileURL(join(dir, "t3-pstack/hooks/opencode.mjs")).href)};\n`);
    }
    writeFileSync(path(".claude/t3-pstack-models.md"), "bug-finder: inherit\n");
    const files = () => readdirSync(outside, { recursive: true }).sort().map((file) => [file, lstatSync(real(file)).isFile() && readFileSync(real(file), "utf8")]);
    const started = () => [...new Set(existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [])].sort();
    return { env, real, named, path, install, files, started, antigravity: antigravityProfile(real("t3/userdata/settings.json"), "antigravity") };
  }
  const note = (stdout) => stdout.split("\n").filter((line) => line.startsWith("This run's home folder is not your account's."));

  test.each(["install", "update", "enable", "doctor", "status", "disable"])("%s leaves every folder outside it alone, and names each in one line", (command) => {
    const { real, named, path, install, files, started, antigravity } = throwaway();
    const before = files();
    const { stdout } = install(command);
    expect(started().filter((dir) => dir.startsWith(real())), `${command} started a CLI on a home outside the throwaway HOME`).toEqual([]);
    expect(files(), `${command} changed a folder outside the throwaway HOME`).toEqual(before);
    expect(started()).toEqual([path(".claude"), path(".codex")]);
    expect(note(stdout)).toHaveLength(1);
    expect(note(stdout)[0].split("left alone: ")[1].split(", ").sort()).toEqual([
      ...Object.entries(named).flatMap(([harness, dirs]) => dirs.map((dir) => `--${harness}-home ${dir}`)),
      `Antigravity ${antigravity}`, `OpenCode ${real("opencode")}`, `OpenCode ${real("xdg/opencode")}`, `model sheet ${real("xdg/t3-pstack/models.md")}`,
    ].sort());
  });

  test("a flag includes its folder, and a link inside the throwaway HOME does not", () => {
    const { named, path, install, started } = throwaway();
    rmSync(path(".claude"), { recursive: true });
    symlinkSync(named.claude[1], path(".claude"));
    const { stdout } = install("doctor", "--codex-home", named.codex[0]);
    expect(started()).toEqual([path(".codex"), named.codex[0]].sort());
    expect(note(stdout)[0]).not.toContain(named.codex[0]);
    expect(note(stdout)[0]).toContain(`--codex-home ${named.codex[1]}`);
    expect(note(stdout)[0]).toContain(`--claude-home ${path(".claude")}`);
  });

  // No test may run on the account's own home, so this names a fake one as it.
  // null is a user without an account entry, as a container can run.
  test.each(["own", "linked", null])("the account's own HOME (%s) still uses every folder outside it", (account) => {
    const { env, real, named, path, install, started, antigravity } = throwaway();
    symlinkSync(path(), path("link"));
    const homedir = account && (account === "own" ? path() : path("link"));
    writeFileSync(path("account.cjs"), `const os = require("node:os");\n` +
      `os.userInfo = () => { ${homedir ? `return { homedir: ${JSON.stringify(homedir)} }` : 'throw new Error("no account entry")'}; };\n` +
      `require("node:module").syncBuiltinESMExports();\n`);
    env.NODE_OPTIONS = `--require ${path("account.cjs")}`;
    const { stdout } = install("update");
    expect(note(stdout)).toEqual([]);
    expect(started()).toEqual([path(".claude"), path(".codex"), ...named.claude, ...named.codex].sort());
    expect(existsSync(join(antigravity, "config/plugins/t3-pstack"))).toBe(true);
    expect(existsSync(real("xdg/opencode/plugins/t3-pstack.js"))).toBe(false);
    expect(readFileSync(real("xdg/t3-pstack/models.md"), "utf8")).toBe("bug-finder: inherit\n");
  });
});
