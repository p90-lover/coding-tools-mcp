# MCP file inspection — Requirements

## 功能概述

Expose bounded filesystem metadata and file integrity checks to Coding Tools MCP clients without requiring a command or returning file contents.

## 需求列表

### FR-1: Inspect workspace paths

WHEN `path_info` is called with an existing file or directory in the workspace or an approved linked root, THE server SHALL return the resolved display path, kind, file byte length when applicable, and modification time in Unix milliseconds when available. It SHALL NOT list directory entries or read file contents.

### FR-2: Verify file integrity

WHEN `file_sha256` is called for an approved regular file no larger than 32 MiB, THE server SHALL stream its bytes and return a lowercase SHA-256 and the number of bytes hashed. IF the file is too large, changes observably while reading, or is not a regular file, THEN no digest SHALL be returned.

### FR-3: Follow current MCP boundaries

WHEN clients list available tools, THE server SHALL advertise both with read-only annotations in the existing file-tool profiles. The tools SHALL use the resolved request working directory, deny paths outside approved roots, and preserve live policy checks and per-project instructions. No new shell, network, or write privilege is granted.

## 非功能需求

- Hash at most 32 MiB; use a bounded buffer and no temporary files.
- Keep read-only metadata structured and compatible with existing `structuredContent` replies.

## 依赖关系

Use the existing workspace resolver, dispatcher, registry, SHA-256 dependency, and chat-adapter path scoping.
