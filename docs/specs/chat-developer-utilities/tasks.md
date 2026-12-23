# Chat developer utilities — Tasks

## 交付物清单

Two discoverable tool definitions, their chat and packaging integration, and regression tests for the text-processing and MCP contracts.

## 任务列表

- [x] Implement bounded JSON Pointer traversal and lossless JSON rendering for numbers (FR-1).
- [x] Normalize TypeScript, ESLint and Cargo diagnostics with explicit truncation (FR-2).
- [x] Register both read-only chat tools and include them in the backend module list (FR-3).
- [x] Verify parsing, authenticated MCP listing/calls, disabled tools, and backend closure (FR-1, FR-2, FR-3).

## 需求覆盖矩阵

| Requirement | Verification |
| --- | --- |
| FR-1 | JSON values, pointer syntax, malformed JSON, precision, byte and output limits |
| FR-2 | Format fixtures, colored Windows paths, empty output, count and response bounds |
| FR-3 | Authenticated chat MCP calls, permissions and backend-bundle dependency closure |

## 文件变更清单

- Add the shared chat developer tools implementation and unit tests.
- Update chat MCP discovery and dispatch, backend packaging and their existing tests.
