<!-- mcp-probe:harness begin — auto-generated; do not edit -->
## MCP (mcp-probe-kit)

> mcp-probe-kit-harness-adapter-version: 4.0.2

- If the user says only “continue”, “start”, or “keep going”, call `resume_plan` first. Pass `plan_id` when known; otherwise pass only `project_root` to recover the latest active/blocked Plan.
- Before confirming there is no resumable Plan, do not inspect the workspace with Bash, call `workflow`, or restart with `start_*`.
- When `resume_plan` returns `mustContinue=true`, do not stop after reporting recovery. Execute `nextStep/nextTool` immediately, call `plan_heartbeat` after each step, and continue until blocked, cancelled, or converged.
- For all other work, read the `mcp-probe:context` block in `AGENTS.md` or Skill `.agents/skills/mcp-probe-kit/SKILL.md` before coding.
<!-- mcp-probe:harness end -->

## Delivery

Follow **GitHub delivery** and **Delivery** in `AGENTS.md`. Keep verified task commits on a reusable branch and join the release owner's batch: one coordinated PR against `main` includes the ready changes, version bump and notes. Do not create a separate PR/build for each small task or follow-up. After verification and merge, the owner uses GitHub packaging when Actions is available. If an outage, billing restriction or spending limit prevents Actions from running, run applicable checks and the supported package build locally without asking again, as described in `AGENTS.md`. Failed checks and permission denials still block delivery. Never start a competing release. Use the coordinated PR, except for `AGENTS.md`'s explicitly authorized unavailable-PR fallback; do not otherwise push directly to `main`.

## Required delivery: batch, merge and publish

Read and follow `AGENTS.md`, especially **GitHub delivery** and **Delivery: every change ships as a release**. The user has standing authorization for verified commits, pushes, a coordinated batch PR, merges and a published build. Deliver the task through its shared release rather than opening one PR and installer build per task. Preserve explicit opt-outs, failed gates and permission boundaries; report actual blockers. Docs/instructions/CI-only changes need no redundant installer or local restart. For packaged app changes, the user's standing request includes the matching supported local update and necessary controlled restart, followed by verification of the loaded version and changed behavior. Follow `AGENTS.md` for checkpoints, preserving active work, one update owner, explicit opt-outs and real permission boundaries; do not ask for repeated routine permission or bypass a denial.

## Reliable GitNexus checks

Prefer `node scripts/gitnexus-check.mjs impact "symbolName"` and, after staging the intended files, `node scripts/gitnexus-check.mjs detect-changes --scope all` for the required CLI gates. See **Reliable GitNexus checks** in `AGENTS.md` for the pinned runtime, `--repo <worktree>` and recovery. Preserve the reporting and incomplete-result rules below.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **coding-tools-mcp** (32223 symbols, 80764 relationships, 898 execution flows).

> Index stale? Run `node .gitnexus/run.cjs analyze --index-only` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? Bootstrap with `npx`, `bunx`, or `pnpm dlx` — e.g. `bunx gitnexus@latest analyze` (npm 11 npx crash; #1939).

## Always Do

- **MUST run impact before editing.** Use `impact({target: "symbolName", direction: "upstream"})` or `node .gitnexus/run.cjs impact "symbolName" --direction upstream --repo .`; report callers, processes, and risk. Never substitute grep for graph analysis.
- **MUST analyze graph changes before committing.** Use `detect_changes({scope: "all"})` (MCP) or `node .gitnexus/run.cjs detect-changes --scope all --repo .` (CLI fallback). `partial: true` or `truncated: true` is not a clean check — a zero means unseen, not unaffected; re-run it. For regression review: `detect_changes({scope: "compare", base_ref: "main"})` or `node .gitnexus/run.cjs detect-changes --scope compare --base-ref "main" --repo .`.
- MUST warn on HIGH/CRITICAL `risk` pre-edit; never use `riskSharedAxes` to waive a HIGH/CRITICAL `risk` warning. Compare File/symbol: MCP File omits axes; Graph-RAG expands File.
- **MUST treat `risk: UNKNOWN` as unresolved, not as low.** An empty caller set is not evidence the symbol is unused — it can also mean the callers are not resolvable by the index (plain-object property access, dynamic dispatch, cross-language calls). `impact` pairs `UNKNOWN` with a `riskNote` saying so. Confirm with a text search before treating the symbol as safe to change or delete; do not proceed on the strength of a zero.
- **MUST use `query({search_query: "concept"})` for concepts/flows, `context({name: "symbolName"})` for a named symbol, or `impact` for blast radius, on read-only callers, dependencies, imports, or execution flow.** Graph first; text search only for empty/`UNKNOWN`/literals.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method before MCP/CLI impact analysis.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis, and never read `UNKNOWN` as an all-clear — it means the walk could not answer, which is the one verdict that requires confirming by other means.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit before MCP/CLI graph change analysis.

## Resources

| Resource | Use for |
| --- | --- |
| `gitnexus://repo/coding-tools-mcp/context` | Codebase overview, check index freshness |
| `gitnexus://repo/coding-tools-mcp/clusters` | All functional areas |
| `gitnexus://repo/coding-tools-mcp/processes` | All execution flows |
| `gitnexus://repo/coding-tools-mcp/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
| --- | --- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
