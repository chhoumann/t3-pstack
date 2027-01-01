// A skill step that asks for a reviewer, second opinion, or judge on another
// vendor's model must take it from the user's model sheet. A step that names no
// source leaves the agent to pick from orchestrator_capabilities, which also
// lists providers the user enabled in T3 Code but left out of the sheet.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { agentSkills, loadModels } from "../tools/generate.mjs";
import { markdownFiles } from "../tools/validate-skills.mjs";

const pluginDir = fileURLToPath(new URL("../plugins/pstack", import.meta.url));
const skillNames = agentSkills(join(pluginDir, "skills")).map((s) => s.name);
const { roles, tiers } = loadModels();
const panelRoles = roles.filter((r) => Array.isArray(tiers[r.tier])).map((r) => r.role);

const ASKS =
  /\b(?:another|other|different) (?:model|vendor|provider|family)\b|\bvendor other than\b|\bsecond opinion\b|\bcross-(?:model|vendor|provider|family) (?:review|judge)/i;

// The one section that defines the pick. Every other step points at it or at a
// panel role's line.
const PHASE_C = /^## Phase C: .*?(?=^## )/ms;
const phaseC = readFileSync(join(pluginDir, "skills/arena/SKILL.md"), "utf8").match(PHASE_C)[0];

const resolves = (sentence) =>
  /\bmodel sheet\b|\*\*arena\*\* skill's Phase C|\/(?:arena|interrogate)\b/.test(sentence) ||
  panelRoles.some((role) => sentence.includes(`\`${role}\``)) ||
  // A step that only names another skill's review resolves in that skill.
  skillNames.some((name) => new RegExp(`\\b${name}'s cross-`).test(sentence));

const asks = markdownFiles(pluginDir)
  // setup-pstack writes the sheet and dispatches nothing.
  .filter((file) => !file.includes("/skills/setup-pstack/"))
  .flatMap((file) =>
    readFileSync(file, "utf8")
      .replace(PHASE_C, "")
      .split("\n")
      .filter((line) => !line.startsWith("#"))
      .flatMap((line) => line.split(/(?<=[.!?]) /))
      .filter((sentence) => ASKS.test(sentence))
      .map((sentence) => ({ file: relative(pluginDir, file), sentence })),
  );

describe("cross-vendor dispatch", () => {
  test("every step that asks for another vendor's model takes it from the model sheet", () => {
    expect(asks.length).toBeGreaterThan(0);
    const anyEnabledProvider = asks.filter(({ sentence }) => !resolves(sentence)).map(({ file, sentence }) => `${file}: ${sentence}`);
    expect(anyEnabledProvider).toEqual([]);
  });

  test("arena's Phase C picks from the sheet's pool and skips the judge when the pool holds only the parent's vendor", () => {
    expect(phaseC).toContain("`arena cross-judge pool` line in the model sheet");
    expect(phaseC).toMatch(/only the parent's vendor[^.]*\bskip/);
  });
});
