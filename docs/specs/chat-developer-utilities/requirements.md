# Chat developer utilities — Requirements

## 功能概述

Give Coding Tools chat agents two ways to work with data they already have without running a terminal command: query a JSON value and extract navigable diagnostics from build or lint output.

## 需求列表

### FR-1: Query JSON

WHEN `query_json` receives valid JSON and an RFC 6901 JSON Pointer, THE tool SHALL return the selected value as JSON, including the original precision of numbers. IF the pointer is omitted, THE tool SHALL select the root. IF the value is too large to return, THE tool SHALL identify its type and size and provide bounded navigation hints for objects and arrays. Invalid JSON, malformed pointers, and missing values SHALL return explicit tool errors without echoing the input.

### FR-2: Extract compiler and linter diagnostics

WHEN `parse_diagnostics` receives TypeScript text output, ESLint JSON, or Cargo newline-delimited JSON in the specified format, THE tool SHALL return bounded structured messages with severity, code and source location when provided. THE result SHALL distinguish omitted diagnostics from an input with no recognized diagnostics. An empty result SHALL NOT be reported as a successful check.

### FR-3: Respect chat add-on permissions

WHEN a session can use the Agent chat add-on, THE `coding-tools` MCP catalog SHALL list both tools as read-only. IF that add-on or all chat tools are disabled, or the credential is preview-only, THE tools SHALL be unavailable. Calls SHALL NOT read files or retained command output, execute programs, use the network, or change settings.

## 非功能需求

- Limit text input to 128 KiB per call, including UTF-8 bytes rather than just character count.
- Return a bounded result and avoid repeating entire input on errors. Use no new package or engine dependencies.

## 依赖关系

Use the existing authenticated chat MCP adapter, Agent chat add-on, and backend bundle closure. The headless server and external Actions tool profiles are unchanged.

## 验收标准

- FR-1: Resolve escaped object keys, valid array indices and `null`; reject malformed or missing pointers; preserve numbers beyond JavaScript's safe integer range; summarize oversized values.
- FR-2: Recognize actual supported diagnostics and ignore unrelated output. Test Windows paths, colored TypeScript output, fileless diagnostics, and result limits.
- FR-3: Verify discovery, policy enforcement, no command/confirmation dispatch, and backend inclusion using local tests.
