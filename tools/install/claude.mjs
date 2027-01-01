import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import {
  check, claudeSource, MARKETPLACE, marketplaceCheck, PLUGIN_ID, readJson, runCli,
  ownedPlugin, preserveExtras, sameNameCheck, sameNameSkill, sameTree, swapInCopy, trustedOnly,
} from "./common.mjs";

const readOr = (path, fallback) => (existsSync(path) ? readJson(path) : fallback);

// The same inline copy works with every Claude account. The empty slot
// keeps Claude from printing a missing-directory error while off.
export function privateClaude({ data, on, pluginRoot, hint }, write, steps = []) {
  const path = join(data, "plugin");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  const present = stat?.isDirectory() && readdirSync(path).length > 0;
  if (stat && (!stat.isDirectory() || (present && !ownedPlugin(path, pluginRoot)))) {
    return check("Claude plugin", false, `unknown owner of ${path}`, `move ${path} aside, then ${hint}`);
  }
  const ok = on ? present && sameTree(path, pluginRoot) : stat && !present;
  if (!ok && write) {
    if (present) preserveExtras(path, pluginRoot, data, steps);
    if (on) swapInCopy(pluginRoot, path);
    else if (present) rmSync(path, { recursive: true });
    if (on || present) steps.push(`${on ? "installed" : "removed"} the T3 plugin at ${path}`);
  }
  if (!on && write) mkdirSync(path, { recursive: true });
  const reason = !stat ? "missing" : on ? "outdated or changed" : "still active";
  return check("Claude plugin", !!(write || ok), write || ok ? path : `${path} ${reason}`, hint);
}

function read(dir) {
  const settings = readOr(join(dir, "settings.json"), {});
  const known = readOr(join(dir, "plugins/known_marketplaces.json"), {});
  const records = readOr(join(dir, "plugins/installed_plugins.json"), {}).plugins?.[PLUGIN_ID] ?? [];
  const user = records.find((r) => r.scope === "user");
  const declared = settings.extraKnownMarketplaces?.[MARKETPLACE];
  return {
    marketplace: declared?.source ? declared : known[MARKETPLACE] ?? declared,
    // The source settings.json declares and the one Claude Code last fetched.
    sources: [declared, known[MARKETPLACE]].filter((m) => m?.source).map((m) => claudeSource(m.source)),
    user,
    records,
    location: known[MARKETPLACE]?.installLocation,
    enabled: settings.enabledPlugins?.[PLUGIN_ID] === true,
  };
}

export function retireClaude(home, { source, trusted, hint, skills }, write, steps = []) {
  const state = read(home.dir);
  const checks = [];
  if (!state.sources.length && (state.marketplace || state.records.length || state.enabled)) {
    const fix = state.enabled && !state.records.length && !state.marketplace
      ? `review and remove ${PLUGIN_ID} from enabledPlugins in ${join(home.dir, "settings.json")}`
      : "review the registration manually before removing or restoring it";
    checks.push(check("marketplace", false, `missing marketplace source for ${PLUGIN_ID} in ${home.dir}`, fix));
  } else if (state.sources.length && !trustedOnly(state.sources, trusted)) {
    checks.push(marketplaceCheck(state.sources, { source, trusted }, "review the marketplace source"));
  } else if (state.sources.length) {
    const root = state.location ?? state.marketplace.source.path ?? join(home.dir, "plugins/marketplaces", MARKETPLACE);
    const catalog = readOr(join(root, ".claude-plugin/marketplace.json"), null);
    const single = catalog?.name === MARKETPLACE && catalog.plugins?.length === 1 && catalog.plugins[0].name === MARKETPLACE;
    const plugin = (...args) => runCli(home.bin, ["plugin", ...args], { CLAUDE_CONFIG_DIR: home.dir, CLAUDE_CODE_PLUGIN_DIRS: "" });
    if (write && state.enabled) plugin("disable", PLUGIN_ID, "--scope", "user");
    if (write && single && state.user) plugin("uninstall", PLUGIN_ID, "--scope", "user", "--keep-data");
    const scoped = state.records.filter((r) => r.scope !== "user");
    if (write && single && !scoped.length) plugin("marketplace", "remove", MARKETPLACE);
    const after = read(home.dir);
    if (state.user && !after.user) steps.push(`uninstalled ${PLUGIN_ID} from the user scope, keeping plugin data`);
    else if (state.enabled && !after.enabled) steps.push(`disabled ${PLUGIN_ID} in the user scope`);
    if (state.marketplace && !after.marketplace) steps.push(`removed the ${MARKETPLACE} marketplace`);
    if (after.marketplace || after.enabled || after.records.length) {
      const why = scoped.length ? scoped.map((r) => `${r.scope} ${r.projectPath}`).join(", ") : !single ? "cannot verify single-plugin marketplace" : "legacy install";
      checks.push(check("marketplace", false, `${home.dir}: ${why}`, `review the remaining scopes, then ${hint}`));
    }
  }
  for (const file of ["settings.local.json", "managed-settings.json"]) {
    const path = join(home.dir, file);
    if (readOr(path, {}).enabledPlugins?.[PLUGIN_ID]) checks.push(check("scope", false, `${path} enables ${PLUGIN_ID}`, "remove that setting"));
  }
  const skillsDir = join(home.dir, "skills");
  for (const name of existsSync(skillsDir) ? readdirSync(skillsDir).sort() : []) {
    const path = join(skillsDir, name);
    const kind = sameNameSkill(name, join(path, "SKILL.md"), skills);
    if (kind === "copy") checks.push(check("plain skill", false, path, "move this copy out of discovery"));
    if (kind === "other") checks.push(sameNameCheck(path, "Claude Code"));
  }
  if (existsSync(home.dir) && (!state.sources.length || trustedOnly(state.sources, trusted))) {
    const listed = JSON.parse(runCli(home.bin, ["plugin", "list", "--json"], { CLAUDE_CONFIG_DIR: home.dir, CLAUDE_CODE_PLUGIN_DIRS: "" }));
    const active = listed.some((p) => p.id?.startsWith(MARKETPLACE + "@") && p.enabled);
    checks.push(check("standalone", !active, active ? `${home.dir} still enables ${MARKETPLACE}` : "no enabled plugin", hint));
  }
  return checks;
}
