#!/usr/bin/env node
// Node 20 or later, no dependencies.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { doctorAntigravity, installAntigravity, retireAntigravity } from "./install/antigravity.mjs";
import { privateClaude, retireClaude } from "./install/claude.mjs";
import { doctorCodex, installCodex, retireCodex } from "./install/codex.mjs";
import { check, hasCli, HOME_REPO, installHint, npxOrigin, ownFolders, parseSource, readJson, sameNameCheck, sameNameSkill, treeDigest } from "./install/common.mjs";
import { summary } from "./install/control.mjs";
import { discoverHomes, launchChecks, privateKiroHomes, readT3Settings, samePath, t3SettingsPath } from "./install/homes.mjs";
import { doctorKiro, installKiro, retireKiro } from "./install/kiro.mjs";
import { privateOpenCode, retireOpenCode } from "./install/opencode.mjs";
import { doctorSheet, moveSheet, readSheet, sheetPath } from "./install/sheet.mjs";
import { FROZEN_HOOKS } from "./plugin.mjs";

const HARNESSES = {
  claude: { name: "Claude Code", off: retireClaude },
  codex: { name: "Codex", install: installCodex, doctor: doctorCodex, off: retireCodex },
  antigravity: { name: "Antigravity", install: installAntigravity, doctor: doctorAntigravity, off: retireAntigravity },
  kiro: { name: "Kiro", install: installKiro, doctor: doctorKiro, off: retireKiro },
  opencode: { name: "OpenCode", off: retireOpenCode },
};
// Released versions read a model sheet only in Claude Code and Codex homes.
const SHEET_HARNESSES = new Set(["claude", "codex"]);

const USAGE =
  "usage: t3-pstack <install|update|doctor|enable|disable|status> [--source <owner/repo|git URL|dir>] " +
  "[--claude-home <dir>]... [--codex-home <dir>]... [--kiro-home <dir>]... [--catalog <file>] [--json]";

// What to converge on comes from the plugin this run installs: the local
// source, or else this package, which is the marketplace's own repo. `skills`
// maps each skill to its SKILL.md, and `codexHook` is the hooks file the
// Codex manifest names, with its pinned digest.
function pluginFacts(root) {
  const plugin = join(root, "plugins/pstack");
  const { roles, tiers, retired } = readJson(join(plugin, "models.json"));
  const hooks = readJson(join(plugin, ".codex-plugin/plugin.json")).hooks.replace(/^\.\//, "");
  const skills = readdirSync(join(plugin, "skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  return {
    pluginRoot: plugin,
    version: readJson(join(plugin, ".claude-plugin/plugin.json")).version,
    skills: new Map(skills.map(({ name }) => [name, readFileSync(join(plugin, "skills", name, "SKILL.md"), "utf8")])),
    codexHook: { path: hooks, sha256: readJson(join(root, FROZEN_HOOKS))[`plugins/pstack/${hooks}`].sha256 },
    roles,
    tiers,
    retired,
  };
}

const writeCommand = (command) => !["doctor", "status"].includes(command);

async function run(argv, env, home) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      source: { type: "string" },
      "claude-home": { type: "string", multiple: true, default: [] },
      "codex-home": { type: "string", multiple: true, default: [] },
      "kiro-home": { type: "string", multiple: true, default: [] },
      catalog: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["install", "update", "doctor", "status", "enable", "disable"].includes(command)) return { usage: true };

  const packageRoot = fileURLToPath(new URL("..", import.meta.url));
  const data = join(home, ".local/share/t3-pstack");
  const marker = join(data, "off");
  const off = lstatSync(marker, { throwIfNoEntry: false });
  if (off && !off.isFile()) throw new Error(`move the unrecognized ${marker} aside`);
  const write = writeCommand(command);
  const update = ["install", "update"].includes(command);
  const on = command === "enable" || (command !== "disable" && !off);
  const spec = values.source || npxOrigin(packageRoot) || HOME_REPO;
  const source = parseSource(spec, home);
  const facts = pluginFacts(source.local ?? packageRoot);
  const trusted = new Set([parseSource(HOME_REPO, home).key, source.key]);
  const hint = installHint(source, on ? "install" : "disable");
  // Verify a release before publishing it. Removal needs no new copy.
  const digest = on && write ? treeDigest(facts.pluginRoot) : undefined;
  const context = { digest, data, on, update, source, trusted, hint, pluginRoot: facts.pluginRoot, version: facts.version, skills: facts.skills, codexHook: facts.codexHook };
  const config = readT3Settings(t3SettingsPath(env, home));
  const { homes: found, settings } = discoverHomes({
    config,
    env,
    home,
    claudeHomes: values["claude-home"],
    codexHomes: values["codex-home"],
    kiroHomes: values["kiro-home"],
  });
  const standalone = (harness, dir, bin = null) => {
    if (existsSync(dir) && !found.some((h) => h.harness === harness && h.dir === dir)) {
      found.push({ harness, dir, from: ["standalone"], bin });
    }
  };
  standalone("antigravity", join(home, ".gemini"));
  standalone("opencode", join(home, ".config/opencode"), "opencode");
  if (env.OPENCODE_CONFIG_DIR) standalone("opencode", resolve(env.OPENCODE_CONFIG_DIR), "opencode");
  const own = ownFolders(home);
  const homes = found.filter(({ dir, from }) => own(dir) || from.some((source) => source.startsWith("--")));
  const sheet = sheetPath(env, home);
  const ownSheet = own(sheet);
  const leftAlone = found.filter((target) => !homes.includes(target))
    .map(({ harness, dir }) => `${values[`${harness}-home`] ? `--${harness}-home` : HARNESSES[harness].name} ${dir}`);
  if (!ownSheet) leftAlone.push(`model sheet ${sheet}`);
  const catalog = values.catalog ? readJson(values.catalog) : null;

  const settingsChecks = settings.secrets.map(({ from, harness }) =>
    check(
      from,
      false,
      "provider home unchecked (secret)",
      `Turn Sensitive off for this home or ${hint} with --${harness}-home for this instance`,
      harness === "kiro" || values[`${harness}-home`].length > 0,
    ),
  );
  const report = { command, on, version: facts.version, source: source.arg, leftAlone, settings: { ...settings, steps: [], checks: settingsChecks }, homes: [] };
  const global = join(home, ".gemini/config/config.json");
  try {
    if (existsSync(global) && readJson(global).plugins?.["t3-pstack"]?.enabled === true) {
      settingsChecks.push(check("global override", false, `${global} enables t3-pstack`, "remove the global override"));
    }
  } catch (err) {
    settingsChecks.push(check("global override", false, `Antigravity unchecked (${err.message})`, `review ${global}`));
  }
  const shared = [join(home, ".agents/skills"), join(home, ".gemini/config/skills")];
  for (const target of homes) if (target.harness === "opencode") shared.push(join(target.dir, "skills"));
  for (const dir of shared) {
    for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
      const file = join(dir, name);
      const kind = sameNameSkill(name, join(file, "SKILL.md"), facts.skills);
      if (kind === "other") settingsChecks.push(sameNameCheck(file, "standalone agents"));
      if (kind === "copy") {
        settingsChecks.push(check("plain skill", false, file, "move this copy out of discovery"));
      }
    }
  }
  // A fresh install and a disabled one can both have no plugin files.
  // Record only the explicit choice. Every run inspects discovery again.
  if (command === "disable" && !off) {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    writeFileSync(marker, "", { flag: "wx" });
  }
  if (command === "enable" && off) unlinkSync(marker);
  if (on) settingsChecks.push(...launchChecks(config, env, home, data));
  const kiroChecks = privateKiroHomes(config, env, home, data, homes);
  if (on) settingsChecks.push(...kiroChecks);
  if (settings.error && settings.error !== "not found") {
    settingsChecks.push(check("settings", false, `${settings.path} unchecked (${settings.error})`, hint));
  }
  try {
    settingsChecks.push(privateClaude(context, write, report.settings.steps));
  } catch (err) {
    settingsChecks.push(check("Claude plugin", false, err.message, err.fix ?? hint));
  }
  if (env.CLAUDE_CODE_PLUGIN_DIRS?.split(delimiter).some((path) => samePath(path, join(data, "plugin")))) {
    settingsChecks.push(check("standalone", false, "CLAUDE_CODE_PLUGIN_DIRS includes the T3 plugin", "remove it from the shell environment"));
  }
  try {
    const ready = settingsChecks.some((c) => c.name === "Claude plugin" && c.ok);
    // The OpenCode entry imports ../plugin/hooks/opencode.mjs from this tree.
    // On inspection, check the requested overlay even if its dependency is stale.
    const overlay = privateOpenCode({ ...context, on: on && (ready || !write) }, write);
    if (on && !ready && overlay.every((c) => c.ok)) {
      settingsChecks.push(check("OpenCode", false, "OpenCode requires the verified private plugin", "resolve the Claude plugin check above"));
    } else settingsChecks.push(...overlay);
  } catch (err) {
    settingsChecks.push(check("OpenCode", false, err.message, hint));
  }
  if (samePath(env.OPENCODE_CONFIG, join(data, "opencode.json"))) {
    settingsChecks.push(check("standalone", false, "OPENCODE_CONFIG includes the T3 plugin", "remove it from the shell environment"));
  }
  for (const target of homes) {
    const harness = HARNESSES[target.harness];
    const row = { harness: target.harness, dir: target.dir, from: target.from, steps: [], checks: [] };
    report.homes.push(row);
    if (target.partialShadow) {
      row.checks.push(check("shadow", false, `${target.dir} shares only one of config.toml and plugins with ${target.partialShadow}`,
        `restore both T3 shadow links or configure a separate Codex home, then ${hint}`));
      continue;
    }
    const cleanup = !on || !harness.install || (target.harness === "antigravity" && target.dir === join(home, ".gemini")) || (target.harness === "kiro" && !target.private);
    const needsCLI = ["codex", "claude"].includes(target.harness);
    if (target.bin !== null && !hasCli(target.bin) && (!cleanup || needsCLI)) {
      const present = needsCLI && ["plugins/cache/t3-pstack", "plugins/marketplaces/t3-pstack"].some((path) => existsSync(join(target.dir, path)));
      row.checks.push(check("CLI", false, `${target.bin} not found, ${target.dir} unchecked`, `install ${harness.name}, then ${hint}`, !present));
      continue;
    }
    if (!cleanup && !write && !existsSync(target.dir)) {
      row.checks.push(check("installed", false, "the home does not exist", hint));
      continue;
    }
    try {
      if (cleanup) {
        row.checks.push(...await harness.off(target, context, write, row.steps));
        continue;
      }
      if (write) row.steps = await harness.install(target, context);
      row.checks.push(...(await harness.doctor(target, context)));
    } catch (err) {
      row.checks.push(check(command === "doctor" ? "doctor" : "install", false, err.message, err.fix ?? hint));
    }
  }
  const sheetHomes = homes.filter((target) => SHEET_HARNESSES.has(target.harness));
  report.sheet = { path: sheet, steps: [], checks: [] };
  try {
    if (update && on && ownSheet) report.sheet.steps = moveSheet(sheet, sheetHomes);
  } catch (err) {
    report.sheet.checks.push(check("move", false, err.message, hint));
  }
  try {
    report.hook = !ownSheet ? "unchecked" : readSheet(sheet).split(/\r?\n/).includes("session hook: off") ? "off" : "on";
    if (on && ownSheet) report.sheet.checks.push(...doctorSheet(sheet, sheetHomes, { catalog, roles: facts.roles, tiers: facts.tiers, retired: facts.retired, hint }));
  } catch (err) {
    report.hook = "unchecked";
    report.sheet.checks.push(check("sheet", false, err.message, `check ${sheet}`));
  }
  const all = [...settingsChecks, ...report.homes.flatMap((row) => row.checks), ...report.sheet.checks];
  report.failed = all.filter((c) => !c.ok && !c.warn).length;
  report.warnings = all.filter((c) => !c.ok && c.warn).length;
  report.summary = summary(report);
  return { report, json: values.json };
}

function render({ command, version, source, leftAlone, settings, homes, sheet, failed, warnings, summary }) {
  const brief = command === "status";
  const note = leftAlone.length
    ? [`This run's home folder is not your account's. Outside it, only a folder that a flag names is used, so these were left alone: ${leftAlone.join(", ")}`]
    : [];
  if (brief && !failed && !warnings) return [summary, ...note].join("\n");
  const lines = [`t3-pstack ${version} from ${source}`, ...note];
  const section = (title, steps, checks) => {
    if (!steps.length && !checks.length) return;
    lines.push("", title);
    for (const step of steps) lines.push(`  - ${step}`);
    for (const c of checks) {
      lines.push(`  ${c.ok ? "ok  " : c.warn ? "warn" : "FAIL"}  ${c.name}: ${c.detail}`);
      if (!c.ok) lines.push(`        fix: ${c.fix}`);
    }
  };
  section(
    `T3 settings: ${settings.path}${settings.error ? ` (${settings.error})` : `, ${settings.instances} supported provider instances`}`,
    settings.steps,
    settings.checks,
  );
  for (const row of homes) section(`${HARNESSES[row.harness].name}  ${row.dir}  (${row.from.join(", ")})`, row.steps, row.checks);
  section(`Model sheet  ${sheet.path}`, sheet.steps, sheet.checks);
  const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  lines.push(
    "",
      (failed ? `${count(failed, "check")} failed` : "Every check passes") +
      (warnings ? `, ${count(warnings, "warning")}.` : "."),
  );
  if (writeCommand(command)) lines.push("Restart open chats and provider servers.");
  return [...lines, summary].join("\n");
}

const home = homedir();
try {
  const { usage, report, json } = await run(process.argv.slice(2), process.env, home);
  if (usage) {
    console.error(USAGE);
    process.exitCode = 2;
  } else {
    console.log(json ? JSON.stringify(report, null, 2) : render(report, home));
    process.exitCode = report.failed ? 1 : 0;
  }
} catch (err) {
  console.error(`t3-pstack: ${err.message}`);
  process.exitCode = 2;
}
