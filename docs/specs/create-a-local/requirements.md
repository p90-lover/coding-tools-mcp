# Local Windows release fallback — Requirements

## 功能概述

When hosted GitHub Actions cannot start jobs, the release owner prepares one Coding Tools Windows build locally. The tool does not dispatch Actions, merge, publish, or install the app.

## 需求列表

### FR-1: Preview and pin one release

WHEN given a full source SHA and a checkout, the tool SHALL print the Windows release steps without executing them unless `--build` is present. IF the worktree is dirty, a submodule is unverified, or the revision changes during a build, the tool SHALL stop without reporting success.

### FR-2: Keep the local gates

Run the Windows Desktop Electron tests, release identity checks, locked headless build and supported packager on the selected checkout. Stop on a failed command. Other applicable PR gates remain required; do not claim hosted or other platforms' checks passed.

### FR-3: Verify the package

Verify the SHA-pinned tunnel input, installer, portable ZIP, update manifest and update packs. Read the version and source identity from the portable archive. Report success only when all local steps completed on the chosen revision.

### FR-4: Apply the standing fallback policy

Project and global instructions use local tests and packaging when Actions is unavailable. Failing checks, permission boundaries, one release owner and safe installation still apply.

## 非功能需求

- The worktree and storage paths must resolve off `C:`. Preserve disk-space requirements and use one lock for builds using the same designated storage root.
- Do not record credentials or write a hosted success status. No app restart, account change or publication is part of this command.

## 依赖关系

Use the Windows release workflow's pins, standard Windows tools and the official Electron packager. Dependencies or protected actions that are unavailable still block the relevant step.
