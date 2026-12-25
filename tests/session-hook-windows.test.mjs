import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

import { hooksFile as antigravityHooksFile } from "../tools/install/antigravity.mjs";
import { hostCases, t3Env } from "./session-hook-hosts.mjs";
import { naming, sheetCases, withSheet, writeSheet } from "./session-hook-sheets.mjs";

const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(pluginRoot, ".codex-plugin/plugin.json"), "utf8"));
const handler = JSON.parse(readFileSync(join(pluginRoot, manifest.hooks), "utf8")).hooks.SessionStart[0].hooks[0];
const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");
const antigravityCommand = JSON.parse(antigravityHooksFile("win32"))["t3-pstack"].SessionStart[0].command;

// `env` is the environment T3 or another app hands the host; by default, T3's.
// The output names the path of whichever sheet was read as `<sheet>`.
async function runHook({ runtime = "codex", arg, sheet, codexHome, homeSheet, machineSheet, context = mandate, host = "cmd", env: hostEnv = t3Env[runtime] } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows hook "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    const sheetRoot = codexHome ? join(fixture, "codex home") : join(profile, ".codex");
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    const sheetPaths = [join(profile, ".config/t3-pstack/models.md"), join(sheetRoot, "t3-pstack-models.md"), join(profile, ".codex/t3-pstack-models.md")];
    for (const [dir, content] of [[join(profile, ".codex"), homeSheet], [sheetRoot, sheet]]) {
      if (content !== undefined) {
        mkdirSync(dir, { recursive: true });
        writeSheet(join(dir, "t3-pstack-models.md"), content);
      }
    }
    if (machineSheet !== undefined) {
      mkdirSync(join(profile, ".config/t3-pstack"), { recursive: true });
      writeSheet(join(profile, ".config/t3-pstack/models.md"), machineSheet);
    }
    const contextPath = join(plugin, "hooks/session-start-context.md");
    if (context === null) rmSync(contextPath);
    else writeFileSync(contextPath, context);
    // Antigravity runs its command in the plugin root with `cmd /c`, and
    // exports PLUGIN_ROOT.
    const antigravity = runtime === "antigravity";
    const command = antigravity ? antigravityCommand : handler.commandWindows.replaceAll("${CLAUDE_PLUGIN_ROOT}", plugin) + (arg ? ` ${arg}` : "");
    const env = {
      SystemRoot: process.env.SystemRoot,
      PATH: join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0"),
      PATHEXT: process.env.PATHEXT,
      USERPROFILE: profile,
      HOME: join(fixture, "other home"),
      [antigravity ? "PLUGIN_ROOT" : "CLAUDE_PLUGIN_ROOT"]: plugin,
      PSExecutionPolicyPreference: "Restricted",
      ...hostEnv,
    };
    for (const name of ["TEMP", "TMP", "LOCALAPPDATA", "APPDATA", "ProgramData", "PSModulePath"]) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    if (codexHome !== undefined) env.CODEX_HOME = codexHome ? sheetRoot : "";
    const executable = host === "cmd" ? process.env.ComSpec ?? "cmd.exe" : "powershell.exe";
    const args = host === "cmd" ? ["/d", "/s", "/c", command] : ["-NoProfile", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")];
    const child = spawn(executable, args, {
      cwd: antigravity ? plugin : undefined,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsVerbatimArguments: host === "cmd",
    });
    const [[status], out, err] = await Promise.all([once(child, "close"), text(child.stdout), text(child.stderr)]);
    return { status, out: sheetPaths.reduce(naming, out), err };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

// CI's Windows job sets this, so a platform check that misfires fails there
// instead of skipping every test.
const required = process.env.PSTACK_REQUIRE_WINDOWS_HOOK === "1";
// Each run has a fixture of its own, so the tests can overlap.
const windows = describe.concurrent.skipIf(process.platform !== "win32" && !required);

windows("Windows Codex SessionStart hook", () => {
  test("injects the shared context without a sheet or Bash", async () => {
    expect(await runHook()).toEqual({ status: 0, out: mandate, err: "" });
    const result = await runHook({ host: "powershell" });
    expect({ ...result, out: result.out.replaceAll("\r\n", "\n") }).toEqual({ status: 0, out: mandate.replaceAll("\r\n", "\n"), err: "" });
  });

  test("reads USERPROFILE when CODEX_HOME is absent or empty", async () => {
    for (const codexHome of [undefined, false]) {
      expect(await runHook({ codexHome, sheet: "session hook: off\n" })).toEqual({ status: 0, out: "", err: "" });
    }
  });

  test("CODEX_HOME takes precedence over USERPROFILE", async () => {
    expect(await runHook({ codexHome: true, sheet: "session hook: off\r\n", homeSheet: "session hook: on\n" })).toEqual({
      status: 0, out: "", err: "",
    });
    expect(await runHook({ codexHome: true, sheet: "session hook: on\n", homeSheet: "session hook: off\n" })).toEqual({
      status: 0, out: mandate, err: "",
    });
  });

  test("the machine sheet decides over the Codex home sheet", async () => {
    expect(await runHook({ machineSheet: "session hook: off\n", sheet: "session hook: on\n" })).toEqual({ status: 0, out: "", err: "" });
    expect(await runHook({ machineSheet: "session hook: on\n", sheet: "session hook: off\n" })).toEqual({
      status: 0, out: mandate, err: "",
    });
  });

  for (const { name, sheet, off, shown } of sheetCases) {
    const does = off ? "injects nothing" : shown.length ? "injects the context and the sheet's lines" : "injects the context";
    test(`${does} when the sheet has ${name}`, async () => {
      expect(await runHook({ sheet })).toEqual({ status: 0, out: off ? "" : withSheet(mandate, shown), err: "" });
    });
  }

  test("shows the machine sheet's lines over the Codex home sheet's", async () => {
    expect(await runHook({ machineSheet: "bug-fix: machine-model\n", sheet: "bug-fix: home-model\n" })).toEqual({
      status: 0, out: withSheet(mandate, ["bug-fix: machine-model"]), err: "",
    });
  });

  test("writes UTF-8 context without an added newline", async () => {
    const context = "Routing context: 中文 café 🚀";
    expect(await runHook({ context })).toEqual({ status: 0, out: context, err: "" });
  });

  test("fails on a runtime it does not know", async () => {
    const result = await runHook({ arg: "cursor" });
    expect(result.status).not.toBe(0);
    expect(result.out).toBe("");
    expect(result.err).toContain("cursor");
  });

  test("fails when the context cannot be read", async () => {
    const result = await runHook({ context: null });
    expect(result.status).not.toBe(0);
    expect(result.out).toBe("");
    expect(result.err).not.toBe("");
  });
});

// The bytes session-start.sh writes for Antigravity.
const antigravityReply = (context) => `{"injectSteps":[{"systemMessage":{"systemMessage":${JSON.stringify(context)}}}]}\n`;

// A Windows T3 keeps each Antigravity profile at a backslashed path.
const windowsHostCases = [
  ...hostCases,
  { name: "T3 Antigravity at a Windows path", env: { GEMINI_HOME: "C:\\Users\\u\\.t3\\userdata\\providers\\antigravity\\default" }, t3: true },
];

windows("Windows SessionStart host gate", () => {
  for (const [runtime, reply, silent] of [["codex", (context) => context, ""], ["antigravity", antigravityReply, "{}\n"]]) {
    describe(runtime, () => {
      for (const { name, env, t3 } of windowsHostCases) {
        test(`${t3 ? "injects the context" : "injects nothing"} in ${name}`, async () => {
          expect(await runHook({ runtime, env })).toEqual({ status: 0, out: t3 ? reply(mandate) : silent, err: "" });
        });
        if (t3) {
          test(`injects the context and the sheet's lines in ${name}`, async () => {
            expect(await runHook({ runtime, env, machineSheet: "bug-fix: configured-model\n" })).toEqual({
              status: 0, out: reply(withSheet(mandate, ["bug-fix: configured-model"])), err: "",
            });
          });
          test(`injects nothing in ${name} when the machine sheet turns the hook off`, async () => {
            expect(await runHook({ runtime, env, machineSheet: "bug-fix: configured-model\nsession hook: off\n" })).toEqual({ status: 0, out: silent, err: "" });
          });
        } else {
          test(`injects nothing in ${name} when the machine sheet has role lines`, async () => {
            expect(await runHook({ runtime, env, machineSheet: "bug-fix: configured-model\nsession hook: on\n" })).toEqual({ status: 0, out: silent, err: "" });
          });
        }
      }
    });
  }
});

windows("Windows Antigravity SessionStart hook", () => {
  const run = (options) => runHook({ runtime: "antigravity", ...options });

  test("injects the shared context as session-start.sh does, without a sheet or Bash", async () => {
    expect(await run()).toEqual({ status: 0, out: antigravityReply(mandate), err: "" });
  });

  test("reads the machine sheet and never the Codex home sheet", async () => {
    expect(await run({ machineSheet: "session hook: off\n" })).toEqual({ status: 0, out: "{}\n", err: "" });
    for (const codexHome of [undefined, true]) {
      expect(await run({ codexHome, sheet: "session hook: off\n" })).toEqual({ status: 0, out: antigravityReply(mandate), err: "" });
    }
  });

  for (const { name, sheet, off, shown } of sheetCases) {
    const does = off ? "injects nothing" : shown.length ? "injects the context and the sheet's lines" : "injects the context";
    test(`${does} when the machine sheet has ${name}`, async () => {
      expect(await run({ machineSheet: sheet })).toEqual({ status: 0, out: off ? "{}\n" : antigravityReply(withSheet(mandate, shown)), err: "" });
    });
  }

  test("escapes quotes, backslashes, tabs, and line ends, and writes UTF-8", async () => {
    const context = 'Routing: "t3-pstack" in C:\\Users\\a b\tcafé 中文 🚀\r\nnext\n';
    expect(await run({ context })).toEqual({ status: 0, out: antigravityReply(context), err: "" });
  });
});

// hooks/opencode.mjs runs the hook with `opencode` on Windows, only for a
// session whose system prompt holds T3's orchestration section, so no
// environment marker decides. It reads only the machine sheet.
windows("Windows OpenCode SessionStart hook", () => {
  const run = (options) => runHook({ arg: "opencode", env: t3Env.opencode, ...options });
  // OpenCode's text names each skill bare, as session-start.sh prints it.
  const openCodeMandate = mandate.replaceAll("t3-pstack:", "");

  test("injects the shared context as session-start.sh does, with no T3 marker in the environment", async () => {
    expect(await run()).toEqual({ status: 0, out: openCodeMandate, err: "" });
  });

  test("reads the machine sheet and never the Codex home sheet", async () => {
    expect(await run({ machineSheet: "session hook: off\n" })).toEqual({ status: 0, out: "", err: "" });
    expect(await run({ sheet: "session hook: off\n" })).toEqual({ status: 0, out: openCodeMandate, err: "" });
  });

  for (const { name, sheet, off, shown } of sheetCases) {
    const does = off ? "injects nothing" : shown.length ? "injects the context and the sheet's lines" : "injects the context";
    test(`${does} when the machine sheet has ${name}`, async () => {
      expect(await run({ machineSheet: sheet })).toEqual({ status: 0, out: off ? "" : withSheet(openCodeMandate, shown), err: "" });
    });
  }
});

// Where `sh` is missing, the plugin runs the PowerShell hook.
describe.skipIf(process.platform !== "win32")("OpenCode's plugin on Windows", () => {
  test("appends the PowerShell hook's text to a session that holds T3's section", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "pstack windows opencode "));
    try {
      const plugin = join(fixture, "plugin with spaces");
      const profile = join(fixture, "user profile");
      cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
      const session = fileURLToPath(new URL("fixtures/opencode-session.mjs", import.meta.url));
      // bun needs more of the Windows environment than PowerShell does, so the
      // run keeps the runner's own, less every variable a gate reads.
      const MARKER = /^(ORCA_|T3CODE_THREAD_ID$|T3_ACP_MCP_ENDPOINT$|CLAUDE_CODE_ENTRYPOINT$|CODEX_INTERNAL_ORIGINATOR_OVERRIDE$|GEMINI_HOME$|XDG_CONFIG_HOME$)/i;
      const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !MARKER.test(name)));
      const r = spawnSync(process.execPath, [session, join(plugin, "hooks/opencode.mjs"), "server", JSON.stringify([{ session: "ses_1", system: "## T3 Code orchestration" }])], {
        env: { ...base, USERPROFILE: profile, HOME: profile },
        encoding: "utf8",
        timeout: 30000,
      });
      expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
      expect(JSON.parse(r.stdout).systems).toEqual([[mandate.replaceAll("t3-pstack:", "")]]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
