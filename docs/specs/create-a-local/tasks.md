# Local Windows release fallback — Tasks

## 交付物清单

- Local Windows release command and focused Node tests.
- Usage instructions and the standing local fallback policy.

## 任务列表

- [x] T-1 (FR-1): Implement the plan and exact-source, storage, disk and concurrency preflight.
- [x] T-2 (FR-2): Wire the required Windows tests and supported packager, with fail-closed sequencing.
- [x] T-3 (FR-3): Verify release input hashes and finished package source and checksums.
- [x] T-4 (FR-1, FR-2, FR-3, FR-4): Add focused tests, exercise the real dry run, and align the repository instructions. Host-level instruction changes are separate from this repository.

## 需求覆盖矩阵

| Requirement | Tasks | Check |
| --- | --- | --- |
| FR-1 | T-1, T-4 | Plan prints the steps, wrong revision or unsafe storage fails. |
| FR-2 | T-2, T-4 | Failed steps prevent packaging; all Windows gates remain in sequence. |
| FR-3 | T-3, T-4 | Wrong hashes, unsafe asset names and wrong source are refused. |
| FR-4 | T-4 | Outage fallback is authorized without granting new privileges. |

## 文件变更清单

- Add `scripts/release/local-windows-release.mjs`, `scripts/release/local-windows-release.test.mjs`, `docs/local-windows-release.md`.
- Update `AGENTS.md`, `CLAUDE.md` and local global user instructions.
