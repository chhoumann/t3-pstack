import { readFileSync } from "node:fs";
import { test, expect } from "bun:test";
import { applySubstitutions, parseSubstitutions } from "../tools/sync.mjs";

const { substitutions } = parseSubstitutions(
  JSON.parse(readFileSync(new URL("../tools/substitutions.json", import.meta.url), "utf8")),
);
const rewrite = (skill, text) => applySubstitutions(text, substitutions, `skills/${skill}/SKILL.md`).text;

test("recall searches T3 and cites thread links or opaque IDs", () => {
  const input = "grep the topic first and then read only the matching chats and only their relevant regions, and skip the current chat plus obvious noise (subagent, eval, and test chats).";
  const rewritten = rewrite("recall", input);
  expect(rewritten).toContain("`t3_thread_search`");
  expect(rewritten).toContain("`t3_thread_read`");
  expect(rewritten).toContain("also inspect the assigned window of listed threads");
  expect(rewrite("recall", "cite chat findings by UUID")).toBe(
    "cite chat findings by the returned T3 link (or the thread ID when the link is absent)",
  );
  expect(rewrite("unrelated", input)).toBe(input);
  expect(rewrite("unrelated", "cite chat findings by UUID")).toBe("cite chat findings by UUID");
});

test("automate-me uses the thread inventory and follows separate page and text cursors", () => {
  const inventory = rewrite(
    "automate-me",
    "Locate the active workspace's transcripts before fanning out. The system prompt names the workspace's `agent-transcripts/` directory. Use only that path. Don't glob across `~/.cursor/projects/*/`.",
  );
  expect(inventory).toContain("`cursor: nextCursor`");
  expect(inventory).toContain("active threads and exclude subagents");
  const read = rewrite("automate-me", "Each slice mining subagent reads transcripts from the workspace-scoped path the parent provides,");
  expect(read).toContain("`earlierPosition` with `beforePosition`");
  expect(read).toContain("`itemId` with `textOffset: nextTextOffset`");
});

test("reflect and the run audit preserve truncated text when reading thread activity", () => {
  const reflect = rewrite("reflect", "Read the whole transcript. Look for corrections the user gave,");
  expect(reflect).toContain('`view: "activity"`');
  expect(reflect).toContain("`afterPosition: -1`");
  expect(reflect).toContain("`itemId` and `textOffset: nextTextOffset`");
  const audit = rewrite(
    "show-me-your-work",
    "Read this run's transcript under the active workspace's `agent-transcripts/` directory (the system prompt names the path). Don't glob across `~/.cursor/projects/*/`. That reads unrelated private chats.",
  );
  expect(audit).toContain('`view: "activity"`');
  expect(audit).toContain("`afterPosition: -1` using `nextPosition`");
  expect(audit).toContain("`itemId` and `textOffset: nextTextOffset`");
  expect(audit).toContain("Stay within this project");
});
