# Local Windows release when GitHub Actions is unavailable

Use this fallback when a service outage, billing restriction or spending limit prevents GitHub Actions from running. It is not a fallback for failed tests. Use the existing coordinated release owner and include the version bump and notes in the one batch. The tool doesn't need GitHub Actions or upload anything; Git, package registries and the public archive download must still be reachable if their inputs aren't cached.

## Inspect the plan

Run this from a clone with the tool, pointing at the dedicated release checkout. The explicit source must equal that checkout's `HEAD`. `--plan` is read-only and doesn't report passing tests.

```powershell
$checkout = 'G:\Projects\coding-tools-worktrees\ct-build'
$source = git -C $checkout rev-parse HEAD
node scripts/release/local-windows-release.mjs --plan --root $checkout --source $source
```

Confirm the revision contains the intended changes and use the same SHA for the build, rather than reading a moving ref again. Check for another build or active update first. The checkout must be clean, with no previous artifacts in `desktop-electron/artifacts/`. Use the workflow's pinned Bun, Go and Rust and a supported Node (the plan prints the versions). Start the tool with Node 26, the version CI's desktop job uses: on Node 22, tests in some desktop files are cancelled with "Promise resolution is still pending". Prepare the toolchains and any missing prerequisites separately, including npm 11 for the Orchestrator renderer. Set `RUSTUP_HOME` to the existing off-C location containing the pinned Rust toolchain. The runner does not install toolchains or change global settings. Git Bash must be able to start child processes, because the desktop suite runs it: Windows' system-wide Mandatory ASLR prevents that (`fork ... 0xC0000142`) unless `bash.exe` is exempt. Run it in a local test environment without live user state; its child processes also receive task-local app and profile directories.

## Run one build

Use one existing shared storage directory off C:. An exclusive lock there prevents two runs of this tool from using the same slot. If a previous run was interrupted, verify no build owns the lock before removing it. The runner requires at least 3 GiB free and runs below normal priority. It puts transient output under the release checkout's `aiTemp/` and keeps package/compiler caches in the requested storage directory.

```powershell
node scripts/release/local-windows-release.mjs --build --root $checkout --source $source --storage 'G:\coding-tools-build-cache\local-release'
```

If the workflow's exact tunnel-client ZIP already exists, supply `--tunnel-archive <path>` to reuse it. The runner checks its SHA-256 either way. It initializes pinned submodules, installs locked dependencies, runs the Windows desktop and release identity tests, builds the locked headless sidecar, runs `package:win`, verifies the portable package identity and checks all listed artifacts against their checksums. A local failure stops the run; the final JSON receipt is emitted only after those steps pass.

## Finish delivery

The receipt covers the Windows desktop build and checks. It does **not** claim that other platform or PR checks ran. Complete any additional applicable gates from the project's CI before merging or publishing. If merging changes the checked tree, rerun the gates whose evidence it invalidates. Don't bypass a protection or tool denial.

Only publish the exact verified merged source and the artifact names listed in the receipt. Use the normal draft-first procedure in [AGENTS.md](../AGENTS.md#releasing-while-github-actions-is-blocked), verify downloaded assets, then use the supported update path. Run the applicable packaged startup smoke in an isolated user profile or VM before publishing; the normal Windows installer smoke registers an app in its test profile and must not be pointed at the live install. Neither a plan nor a local artifact is proof of a published release or an installed app update.
