# Local Windows release fallback — Design

## 概述

Keep the local Windows tool separate from the GitHub workflow and application runtime. It verifies one commit without selecting, merging or publishing a release on anyone's behalf.

## 技术方案

对应需求：FR-1, FR-2, FR-3, FR-4.

- `--source <full SHA>` is required. `--root` optionally identifies a separate clean build checkout. Without `--build` the CLI only displays the plan. Building needs a pre-existing `--storage` directory off the system drive; cooperating builds share that directory.
- The CLI reads workflow pins as data, without evaluating workflow YAML. It runs the same repository tests and Windows package commands in sequence. `--tunnel-archive <path>` can supply the cached file; if omitted, use or fetch the workflow's checksum-pinned archive in the build scratch.
- Before reporting success, compare the package manifest's source and product identity and check the expected release assets and SHA-256 hashes. Preserve earlier artifacts and an existing lock. The release owner follows the normal publication and install procedure after all other applicable gates pass.

## 文件结构

- `scripts/release/local-windows-release.mjs`: plan, preflight, build and artifact verification.
- `scripts/release/local-windows-release.test.mjs`: focused plan and failure cases.
- `AGENTS.md`, `CLAUDE.md`, and `docs/local-windows-release.md`: local fallback policy and procedure.
