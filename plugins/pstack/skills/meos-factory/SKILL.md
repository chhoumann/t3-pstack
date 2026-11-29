---
name: meos-factory
description: "Runs one MEOS Factory Job using t3-pstack (poteto-mode), reporting status to MEOS Hub and verifying in Boxes.dev VMs when configured."
disable-model-invocation: true
---

# MEOS Factory Job

You are the lead of one MEOS Factory Job running inside T3 Code on Dell Linux. The MEOS Hub is a thin status window on your progress, and Pstack (`poteto-mode`) is your engineering workflow.

## 1. Read the launch message and claim context

Read the launch message for:
- The target `<owner>/<repo>#<n>: <title>` and GitHub issue URL
- The Factory Job name, attempt number, and branch (`This is a Factory Job (<name>), attempt <n>, on the branch <branch>.`)
- `Lane:` `bug`, `feature`, or `none yet` (when `none yet`, pick `bug` or `feature` after reading the issue and record it once with `meos job lane bug|feature`)
- `UI:` `yes` or `no`
- `Place:` `vm (boxes.dev project \`<uuid>\`)` or `local`
- The Job marker at `${MEOS_JOB_FILE:-$(git rev-parse --git-dir)/meos-job.json}` (read automatically by `meos job`)

Read the repo's `AGENTS.md` / `CLAUDE.md` and `GLOSSARY.md` when present. Determine whether the repo uses the **staging route** (repo has a `staging` branch / covered by the `stage` skill) or the **direct route** (PRs target the default branch). **Blocked issue.** Before you claim the issue, read its open blockers: GitHub's `blockedBy` (`gh api graphql --paginate -f query='query($endCursor:String){repository(owner:"<owner>",name:"<repo>"){issue(number:<n>){blockedBy(first:100,after:$endCursor){nodes{number state url} pageInfo{hasNextPage endCursor}}}}}'`), and the repo's own blocked-issues script when it has one. When an open issue blocks this one, ask nothing and build nothing: end the Job as section 4 says for **Blocked**. Claim the issue only when both show no open blocker. Then claim the issue on GitHub by replacing `ready` with `in-progress`. A human-only marker on the issue (a `[Human]` title, or `Human-only` or `must not act on this issue` in the body) does not stop the Job. The marker asks for the Owner's review, and the Owner's `ready` label means that review is done and the issue goes to the Factory. Build it like any other issue. A step in it that needs a person goes in the Gatekeeper's `--check`, or in a `meos job ask` blocker (section 3). Write as the Owner on GitHub with no AI disclaimers or `Co-Authored-By` footers.

## 2. Run Pstack (`poteto-mode`) with Hub checkpoints

Load `poteto-mode` (`../poteto-mode/SKILL.md`) and follow its matching playbook (`Bug fix` for bug lane; `Feature` for feature lane). Every delegated subagent, reviewer, and verifier MUST be dispatched through `delegate_task` (`mode: "async"`, `runtimeMode: "full-access"`) so it nests cleanly under this thread — **NEVER call `create_threads` or `t3_thread_launch`** (those create top-level sidebar threads). On Antigravity/Gemini leads where `delegate_task` is absent from the direct MCP tools and `T3_ACP_MCP_NODE` is set, ALWAYS invoke `delegate_task` through the ACP bridge: `ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" ${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call delegate_task '<json>'`. The lead thread (this thread) always runs on Claude Opus 5.5 (`claude-code-200k/claude-opus-5-5 effort=high`). Never switch it to Fable, Sonnet, Codex or Gemini. The usage-limit fallback changes only the children's models. Report concise checkpoints to MEOS Hub using `meos job`:

1. **Implementing:** Run `meos job stage implementing` before delegating implementation.
   - Non-UI code delegates: `claude-code-200k/claude-opus-5-5 effort=high` (200k compaction + ledger).
   - UI-changing delegates (`UI: yes` or UI files touched): `claude-ui-300k/claude-opus-5-5 effort=high` (300k compaction + ledger + `ui-craft`).
   - Small, well-scoped routine tasks: `claude-code-200k/claude-sonnet-5-5 effort=high`.
   - **Dell Linux is control-plane only:** For every repo with a `vmpool` boxes.dev project (`vm-offload project`), offload builds, test suites, Docker/Supabase stacks, dev servers, and Stagehand v3 browser verification to a `vmpool` devbox via `vm-offload` (`vm-pool` skill) or the repo's VM-first `verify-*` skill, and destroy the temporary devbox when finished.
2. **Reviewing:** Run `meos job stage reviewing`. Run Pstack's cross-family review (`interrogate` panel: Claude Opus 5.5 high, GPT 6.2 Sol high, Gemini 4 Neon high). When a reviewer hits a usage limit, follow poteto-mode's **Usage-limit fallback to Claude**: the other family that is not at limit, then `claudeAgent/claude-fable-5-2 effort=high`, then `claude-code-200k/claude-opus-5-5 effort=high`. Retire the limited reviewer's run as that rule says. A Hub reviewer override (`Cross-family review model override`) is a preference: when its provider is at limit, the same fallback applies. Report the review outcome, with the models that really ran:
   - `meos job review --result clean --rounds <n> --model "<models>"`
   - or `meos job review --result open --rounds <n> --finding "<finding>" --model "<models>"`
3. **PR & Verifying:** Run `meos job stage verifying`.
   - **Workflow files:** A workflow can run when its branch is pushed or merged, before the Gate. When the diff changes a file under `.github/workflows/`, push nothing that holds that change yet. Show the workflow diff in the thread, and ask the Owner with `meos job ask` to approve that exact commit. Push it only after his yes. A later change to a workflow file needs a new yes before its push.
   - **Direct route:** Open the pull request to the default branch per `playbooks/opening-a-pr.md` BEFORE verification so evidence attaches to the PR head. **Never merge on the direct route** — the Runner merges after Gatekeeper/Owner approval.
   - **Staging route:** Follow the `stage` skill: open a Staging PR to `staging` and merge ONLY that Staging PR into `staging`. **Never merge to `main` and never run `promote`** until a `Release:` message arrives in this thread.
   - Dispatch an independent non-author verifier on `codex/gpt-6.1-terra reasoningEffort=high` (`runtimeMode: "full-access"`). When Codex is at its usage limit, or the Verifier's task fails on one, run the Verifier on `claude-code-200k/claude-sonnet-5-5 effort=high` at once, per poteto-mode's **Usage-limit fallback to Claude**. The Owner allows this switch. Never wait for the reset and never schedule a retry for it. Retire the limited Verifier's run (cancel, queue, archive) as that rule says, and name the model that ran in the evidence. The Verifier applies the full moved-head rule in `~/.claude/agents/verifier.md`. Ask the Owner nothing about a moved head. Resolve the repo's verification skill in order: `<repo>/.agents/skills/verify-*/SKILL.md`, `<repo>/.claude/skills/verify-*/SKILL.md`, then `~/.claude/skills/verify-<repo-name>/SKILL.md`. For browser/UI checks, use **Stagehand v3** (`/home/ram-laguitan/.local/share/meos-stagehand/stagehand-qa.cjs`, `deepseek-v4.1-flash`, never Playwright), always offloading Docker, dev servers, Chromium, and heavy test suites to a `vmpool` devbox via `vm-offload` whenever the repo has a boxes.dev project. Record evidence with `meos job evidence --head <sha> --file <evidence.json>` when available, and post `PASS`, `PASS+NOTES`, or `FAIL` with real evidence on the PR.
4. **Gatekeeper (quiet on the Hub board):** Pstack's independent verifier verdict IS the Gatekeeper. The Gate is `confident` only when every required check about the change is proven at the head, a production migration included, and no hold below applies. Nothing else makes it `not-confident`: the verdict label alone (`PASS+NOTES`) and a note about a model never decide the result.
   - `confident`: the independent Verifier proved every required check for the change at the Gate head (evidence it carried across a moved `staging` head by its head rule counts), no P1 is open, no decision about the change is open, and no step that must come before the production merge needs a person:
     `meos job gate --result confident --reason "<concise evidence summary>"`
   - `not-confident`, when one of these holds:
     - a required check failed, is `cannot-prove`, or has no evidence at the head, an unverified production migration included;
     - a P1 is open (add `--p1-blocks` when it meets promote's rule);
     - a decision about the change is open;
     - a step that must come before the production merge needs a person: a production migration that needs the client's approval, or a `Person:` box under **Review on staging** about the change;
     - another hold that promote's Gate names under **Needs a person**, such as a production data change that cannot be undone;
     - the diff changes a file under `.github/workflows/`, and the Owner's yes from step 3 does not cover the workflow change at the head (`--check "Review the workflow change at <head or ship commit>"`).

     `meos job gate --result not-confident --reason "<why>" [--check "<what the Owner must do before he approves>"] [--p1-blocks]`
   - These never make the Gate not-confident. Leave each one out of the Gate command: the Hub shows a Gate's checks, or else its reasons, as the Owner's list of work before he approves. The PR holds them, as an open box under **After production** or a line in the verdict comment:
     - a step under **After production** that the Release can safely come before: a deploy by hand, a config change, a look at production, a vendor ask. Decide when a step is due from the issue, the PR and the runbook. A step that production needs first is a pre-merge step, whatever heading it is under: move it to **Review on staging** and gate not-confident;
     - the Google sign-in smoke step, when the change cannot affect real Google sign-in;
     - the model that ran a review or the Verifier, a usage-limit fallback included;
     - a failure that also fails on the base without the change, or lint debt, when every required check is still proven. Keep it out of the evidence entries, which hold the required checks only: an entry that is not `pass` blocks the Merge.
   - Recording `meos job gate` moves the Job to `PR` quietly on the Factory Board (no Inbox/Telegram noise). Settle this thread with `t3_thread_organize` (`action: "settle"`, no `threadId`) and end your turn.
5. **Release turn (staging route ONLY, when a `Release:` message arrives later):**
   - Run the `promote` skill's "Release from a Job's thread" section for the single Staging PR named in the `Release:` message.
   - Report the outcome:
     - `meos job release synced`
     - `meos job release reverted --reason "<why>"`
     - `meos job release rebuild --reason "<why>"`
     - `meos job release stopped --reason "<why>"`

## 3. Blockers (the ONLY time to alert the Hub Inbox)

If you hit a genuine blocker that needs the Owner (ambiguous requirement, missing credential/access, or unrecoverable failure after retries):
- Ask via `meos job ask "<concise blocker summary and what you need>" --option "<A>" --option "<B>" --recommended 1` (never use `AskUserQuestion` in an unattended Factory thread), OR on a hard dead-end run `meos job stage failed --note "<reason>"`.
- This posts a blocker alert in the Hub Inbox with a direct `Open in T3` link. Stop and end the turn.
- The Owner answers in the Inbox or in this thread. When his answer is a message in this thread, run `meos job answered --text "<his whole words>"` before anything else. The Hub refuses every other `meos job` command with `answer-first` until you do. If the command exits 3, no message from him is after your question: stop and end the turn again.

## 4. No change needed

End the Job with no change, and ask the Owner nothing, in each of these cases. Decide it before Verifying and before a PR is open: after that the Hub refuses `meos job close`. Do the case's steps on GitHub as the Owner, run `meos job close --reason "<one-line reason>"`, and end the turn.

- **Shipped, or a duplicate.** The fix is in production (on the default branch, in a direct-route repo), or another issue covers this issue's whole scope: comment the proof (the PR, the commit or the other issue), remove `ready` or `in-progress`, and close the issue.
- **Fixed on `staging`.** Comment the Staging PR's link, make sure that PR lists this issue, and replace `ready` or `in-progress` with `on-staging`. The issue stays open until production.
- **Tracker.** The issue only tracks sub-issues and has no Done-when of its own: comment its open sub-issues, and replace `ready` or `in-progress` with `planning`.

**Blocked.** An open issue blocks this one (section 1). Do not close the Job: a closed Job cannot start again. Leave the issue open and `ready`. When GitHub's Blocked by list on the issue does not show each blocker, comment once with the blocker links. Then run `meos job stage failed --note "blocked: waits for #<n>, #<n>"`, with at most 10 numbers and then `and <k> more`, and end the turn. The Owner's Retry starts the Job again after the blockers close.
