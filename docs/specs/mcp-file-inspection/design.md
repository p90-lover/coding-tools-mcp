# MCP file inspection — Design

## 概述

Add narrow file observations through the shared MCP dispatcher without changing existing file behavior or permission mode.

## 技术方案

- FR-1: `path_info` uses the same workspace resolver as scoped file listing. Call `symlink_metadata` on the resolved path and reject unsupported types. Return `path`, `kind`, `size_bytes`, and `modified_unix_ms` without opening file contents.
- FR-2: `file_sha256` verifies that the scoped path and open handle are regular files. Use the existing SHA-256 crate and cap reads at the size limit plus one byte to detect growth. Check length and modification time on the same handle before returning `path`, `size_bytes`, and `sha256`. No temporary files or subprocesses.
- FR-3: Extend the existing file schemas and profiles, live-policy observation refresh, default working directory, project-instructions routing and desktop chat path mapping. Do not change how existing tools resolve paths or receive permission.

## 文件结构

Use the shared Rust tools under `src-tauri/src/tools`, the existing HTTP contract tests, and the Electron chat adapter. The existing public MCP tools and the headless service use the same dispatcher.

## 测试策略

Verify the advertised schemas, known SHA-256 fixture, missing and out-of-root paths, symlink escape rejection, changed or oversized input, and both tools from the read-only profile. Check that the desktop adapter scopes their path arguments.
