# MCP file inspection — Tasks

## 交付物清单

- Shared file handlers and Rust and JavaScript contract tests.
- MCP schema, catalog, live policy and path routing for both tools.
- Verified task commit and one coordinated version bump, bilingual release notes, and GitHub package when the gates pass.

## 任务列表

- [x] T1 (FR-1, FR-2): Implement the scoped file observations and fixed hashing budget. Reuse `Workspace::resolve_existing` and add coverage for non-regular, oversized and out-of-root paths.
- [x] T2 (FR-3): Register the two structured read-only names alongside `read_file`. Extend the dispatcher and chat adapter, with JSON-RPC and project-scope coverage.
- [ ] T3 (FR-1, FR-2, FR-3): Run the applicable Rust, desktop and graph checks, then ship only verified changes in the coordinated GitHub release.

## 需求覆盖矩阵

| Requirement | Checks |
| --- | --- |
| FR-1 | T1 metadata and scoped resolution; T3 verification |
| FR-2 | T1 digest and bounded reads; T3 verification |
| FR-3 | T2 discovery, permission, routing; T3 verification |

## 文件变更清单

- `src-tauri/src/tools/file.rs`, `dispatch.rs`, `registry_definitions.rs`, `catalog.rs`, `live_policy.rs`, and `project_context.rs`: implementation and assertions.
- `aiTemp/oauth-popup/http_flow.rs`: update the authenticated catalog contract.
- `desktop-electron/electron/chat-agent-tools.cjs` and its tests: route approved path arguments.
- `docs/releases/`: bilingual notes in the coordinated release.
