"use strict";

// The shell shapes agents really send (from 775 approval requests of 27 chats, 2026-11-23 to 11-26),
// which the native reviewer clears with no model and no quota, and what must still go to review.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAgentOrchestratorWorkflow } = require("../electron/agent-orchestrator-workflow.cjs");

const { readOnlyInspection, nativeCommandReview, routineCommand } = createAgentOrchestratorWorkflow({ requestHeadless: async () => ({ ok: true }) });

const FOLDER = "F:\\clash of clan macro";
const none = { stat: async () => { throw new Error("ENOENT"); }, readFile: async () => "" };
const native = (command, shell = null, cwd = null) => nativeCommandReview(command, FOLDER, cwd, { files: none, shell });

test("bash requests: rtk, Git Bash drive paths, /dev/null, locals, loops, filters", async () => {
  for (const command of [
    // rtk (the agents' token-saving hook) only filters output.
    "cd \"F:/clash of clan macro\" && rtk read training/.compute_lease 2>/dev/null; echo \"---\"; rtk ls -la training 2>/dev/null",
    "rtk git log --oneline -5", "rtk grep -n \"cpu_fallback\" src", "rtk git -C scripts diff --stat",
    // Git Bash writes the drive as /f/.
    "cd \"/f/clash of clan macro\" && ls -la runtime/accounts | head -20",
    // Output dropped to /dev/null writes no file.
    "git status --short >/dev/null 2>&1; git log -1 --format=%h", "cat README.md &>/dev/null",
    // A local set to a literal, expanded in quotes.
    "wt=scripts; git -C \"$wt\" log --oneline -3", "d=runtime/accounts; ls \"${d}\" | wc -l",
    // A loop over fixed words.
    "cd \"/f/clash of clan macro\" && for t in 78155519 860b5730; do echo \"== $t\"; rtk grep -c \"instance:$t\" runtime/accounts/scheduler.json 2>/dev/null | head -2; done",
    // Routine commands whose output is only filtered.
    "./.venv/Scripts/python.exe -m pytest tests/test_planner.py -q 2>&1 | tail -25", "npm test 2>&1 | tail -40",
    // find and sed only listing and printing.
    "find . -maxdepth 3 -name \"*scan*\" -not -path \"./.git/*\" 2>/dev/null | head -10",
    "sed -n '9440,9500p' runtime/logs/autoplay.log", "sed -n '9984,$p' runtime/logs/autoplay.log | cut -c1-600",
    "sed -n '/error/p' logs/run.log | uniq | tr -d '\\r'",
  ]) assert.ok(await native(command, "bash"), `native: ${command}`);
});

test("PowerShell requests: environment setup, gh and git reads, strings with locals, casts and indexing", async () => {
  for (const command of [
    "$env:GH_NO_UPDATE_NOTIFIER='1'; $env:GH_NO_EXTENSION_UPDATE_NOTIFIER='1'; gh pr list -R owner/repo --state open --json number,title",
    "$env:TEMP = 'G:\\aiTemp'; $env:TMP = $env:TEMP; git status --short",
    "$env:NODE_OPTIONS = ''; $env:NODE_V8_COVERAGE = $null; git log -1",
    "gh run list -R owner/repo --workflow windows.yml --limit 5", "gh pr view 1365 --json state,mergedAt --jq '.'",
    "gh api repos/owner/repo/git/ref/heads/main --jq '.object.sha'", "gh api \"repos/owner/repo/contents/src?ref=main\" --jq '[.[].name]'",
    "gh api user --jq '{login,id}'", "gh auth status",
    "git ls-remote --heads origin refs/heads/main", "git diff-tree --no-commit-id --name-status -r HEAD", "git worktree list --porcelain",
    "git branch --show-current", "git remote -v", "git config --get remote.origin.url", "git stash list", "git tag -l \"v0.8.*\"",
    "git merge-base HEAD origin/main", "git status -u", "git check-ignore -v -- CLAUDE.local.md",
    // A local printed in a string, its property and its joined values.
    "Set-Location \"F:\\clash of clan macro\"\n$fix = (Get-Item scripts\\window_geometry.js).LastWriteTime\nWrite-Output \"  mtime: $fix\"",
    "$proc = Get-Process -Name python -ErrorAction SilentlyContinue; \"pids: $($proc.Id -join ',')\"",
    "$root = 'F:\\clash of clan macro\\scripts'; Get-ChildItem \"$root\\*.js\" | Select-Object Name",
    // Casts and indexing.
    "$lines = Get-Content logs\\run.log; $lines[-5]; $lines[0]; [int]$lines.Count",
  ]) assert.ok(await native(command, "powershell"), `native: ${command}`);
  assert.ok(routineCommand(".venv/Scripts/python.exe -m pytest tests -q"));
});

test("a program a bash (or unknown) shell would run is never read as a printed string", async () => {
  // In bash a quoted first word or a variable is the program it runs. These passed as "inspection".
  for (const command of [
    "\"./scripts/deploy.sh\"", "'npm' publish", "\"python\" -c 'print(1)'", "cd src && \"./run.sh\" --force",
    "\".venv/Scripts/python.exe\" -c \"import server\"", "p=./deploy.sh; $p", "ls ./deploy.sh; $_",
    // bash reads \" outside quotes as a plain character: the rm is outside its quotes.
    "echo a\\\" ; rm -rf src ; echo b\\\"", "echo it\\'s ; npm publish ; echo \\'",
  ]) {
    for (const shell of ["bash", null]) {
      assert.equal(readOnlyInspection(command, FOLDER, null, { shell }), null, `not inspection (${shell}): ${JSON.stringify(command)}`);
      assert.equal(await native(command, shell), null, `not native (${shell}): ${JSON.stringify(command)}`);
    }
  }
  // PowerShell prints a string (and a string followed by anything is a parse error: nothing runs).
  assert.ok(readOnlyInspection("if (Test-Path x) { 'present' } else { 'missing' }", FOLDER, null, { shell: "powershell" }));
});

test("what the widened rules must still send to review", async () => {
  for (const [command, shell] of [
    // Environment that changes what runs, or reads a secret.
    ["$env:PATH = 'C:\\tools'; git status", "powershell"], ["$env:NODE_OPTIONS = '--require x.js'; npm test", "powershell"],
    ["GIT_PAGER=calc git log", "bash"], ["export PATH=/tmp/x; git status", "bash"], ["http_proxy=http://evil:1 git ls-remote origin", "bash"],
    ["$env:GH_TOKEN = 'x'; gh pr list", "powershell"], ["Write-Output \"$env:CPA_KEY\"", "powershell"], ["\"${env:CPA_KEY}\"", "powershell"],
    ["Get-Content \"$c:secret.txt\"", "powershell"], ["\"$home\"", "powershell"],
    // gh that writes or opens a browser.
    ["gh pr create --fill", "powershell"], ["gh pr merge 12 --squash", "powershell"], ["gh api -X POST repos/o/r/issues", "powershell"],
    ["gh api repos/o/r/issues -f title=x", "powershell"], ["gh api graphql", "powershell"], ["gh api --input body.json repos/o/r", "powershell"],
    ["gh pr view 12 --web", "powershell"], ["gh pr view 12 -w", "powershell"], ["gh release download v1", "powershell"],
    // git that writes, runs a program or names one.
    ["git diff --output=AGENTS.md", "powershell"], ["git log -p --output=x.txt", "powershell"], ["git ls-remote --upload-pack=calc origin", "powershell"],
    ["git ls-remote -u calc origin", "powershell"], ["git ls-remote 'ext::sh -c calc' x", "powershell"], ["git constructor", "powershell"],
    ["git branch -D main", "powershell"], ["git branch new-feature", "powershell"], ["git config user.name x", "powershell"],
    ["git config --unset user.name", "powershell"], ["git config --edit", "powershell"], ["git stash push", "powershell"], ["git tag v9", "powershell"],
    ["git worktree add ..\\x", "powershell"], ["git remote add evil https://x", "powershell"], ["git reflog expire --all", "powershell"],
    // A write whose target comes from the pipeline, a command's output, or a pipe.
    ["Get-Content list.txt | ForEach-Object { Set-Content $_ 'x' }", "powershell"], ["Get-ChildItem | Set-Content -Value x", "powershell"],
    ["Get-Content list.txt | Move-Item -Destination out", "powershell"], ["Get-ChildItem | Copy-Item -Destination out", "powershell"],
    ["$p = Get-Content paths.txt; Set-Content \"$p\" x", "powershell"], ["$p = Get-Content paths.txt; Get-Content \"$p\"", "powershell"],
    ["foreach ($f in 'a.txt','b.txt') { Set-Content \"$f\" x }", "powershell"],
    // find and sed that delete, run or write.
    ["find . -name '*.tmp' -delete", "bash"], ["find . -exec rm {} ;", "bash"], ["find . -fprint out.txt", "bash"],
    ["sed -i 's/a/b/' x.txt", "bash"], ["sed -n 's/a/b/w out.txt' x.txt", "bash"], ["sed 's/a/b/' x.txt", "bash"], ["sed -n '1e calc' x", "bash"],
    // .NET statics that run, read the environment or write; a method on an indexed item.
    ["[Diagnostics.Process]::Start('calc')", "powershell"], ["[Environment]::GetEnvironmentVariable('CPA_KEY')", "powershell"],
    ["[IO.File]::WriteAllText('x.txt', 'y')", "powershell"], ["$x = Get-ChildItem; $x[0].Delete()", "powershell"], ["[pscustomobject]@{ a = 1 }", "powershell"],
    // rtk's own commands and options; bash loops over a command's output; paths outside the folder.
    ["rtk init -g", "bash"], ["rtk -c calc", "bash"], ["for f in $(ls); do cat $f; done", "bash"], ["cd /c/Windows && ls", "bash"],
    ["wt=../other; git -C \"$wt\" status", "bash"], ["gh api /repos/o/r --jq .x", "powershell"],
    // A routine command piped into anything but a filter.
    ["npm test 2>&1 | Set-Content AGENTS.md", "powershell"], ["npm test | sh", "bash"],
  ]) {
    assert.equal(readOnlyInspection(command, FOLDER, null, { shell }), null, `not inspection: ${JSON.stringify(command)}`);
    assert.equal(await native(command, shell), null, `not native: ${JSON.stringify(command)}`);
  }
});
