# Chat developer utilities — Design

## 概述

This design covers FR-1, FR-2, and FR-3. It adds data processing to Coding Tools chats without giving the agent an additional execution path.

## 技术方案

An in-process `chat-developer-tools.cjs` module owns the schemas and text processing. `chat-agent-tools.cjs` reserves both names to the app, associates them with the Agent add-on, and dispatches after its existing session and group checks. The implementation is independent of the account, filesystem, terminal and headless service. Include the module in the backend bundle so that the installed and swappable backends expose the same tools.

## 接口设计

- `query_json({text, pointer?})`: validates JSON and resolves the pointer through own properties and canonical array indices. Return a JSON string so the protocol serializer does not round numeric identifiers. If the selected value is larger than 8 KiB, return its type and serialized size, plus a small key sample or array length where applicable.
- `parse_diagnostics({text, format})`: `typescript` accepts ordinary and pretty `tsc` output; `eslint` accepts `eslint --format json`; `cargo` accepts `cargo check --message-format=json` and related Cargo JSON. Normalize messages to `{severity, message, file?, line?, column?, code?}` and distinguish total recognized and returned records. File names are text, not paths to open.
- Both tools return standard MCP errors for invalid arguments. The input cap, per-field limits and result cap bound work and output; neither tool confers any ability to run the commands whose output it understands.

## 文件结构

- `desktop-electron/electron/chat-developer-tools.cjs`: tool schemas and parsers.
- `desktop-electron/electron/chat-agent-tools.cjs`: catalog and authenticated dispatch.
- `desktop-electron/electron/backend-bundle.cjs`: backend module list.
- `desktop-electron/tests/`: parser, MCP and packaging checks.

## 验证设计

Run the standalone parser tests and the chat MCP and backend-bundle suites. Verify that authenticated calls do not reach the headless command dispatcher or approval callback, while preview-only credentials and a disabled add-on cannot call either tool.
