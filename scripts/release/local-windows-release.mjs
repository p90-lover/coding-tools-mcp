import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const currentRoot = fileURLToPath(new URL('../../', import.meta.url));
const workflow = '.github/workflows/electron-windows-release.yml';
const headless = 'rust-core/coding-tools-headless/Cargo.toml';
const desktop = 'desktop-electron';
const artifactsPath = `${desktop}/artifacts`;
const minFree = 3 * 1024 ** 3;
const sha40 = /^[0-9a-f]{40}$/;
const versionPattern = /^\d+\.\d+\.\d+(?:-[\da-z]+(?:[.-][\da-z]+)*)?$/i;
const digestPattern = /^[0-9a-f]{64}$/;
const require = createRequire(import.meta.url);

function capture(command, args, cwd, env = process.env) {
  return execFileSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 ** 2 }).trim();
}

export function workflowPins(text) {
  const env = text.match(/^env:\s*\r?\n((?: {2}\S[^\n]*\r?\n)+)/m)?.[1] ?? '';
  const read = (key, valid) => {
    const values = [...env.matchAll(new RegExp(String.raw`^  ${key}: ['"]?([^\s'"]+)['"]?\s*$`, 'gm'))];
    if (values.length !== 1 || !valid.test(values[0][1])) throw new Error(`Missing or invalid ${key} in ${workflow}`);
    return values[0][1];
  };
  return {
    node: read('NODE_VERSION', /^\d+$/),
    bun: read('BUN_VERSION', versionPattern),
    go: read('GO_VERSION', versionPattern),
    rust: read('RUST_TOOLCHAIN', versionPattern),
    tunnelUrl: read('TUNNEL_RELEASE_URL', /^https:\/\/github\.com\/openai\/tunnel-client\/releases\/download\/v[\da-z.-]+$/i),
    tunnelArchive: read('TUNNEL_ARCHIVE', /^tunnel-client-v[\da-z.-]+-windows-amd64\.zip$/i),
    tunnelSha: read('TUNNEL_ARCHIVE_SHA256', digestPattern),
  };
}

export function windowsSteps(node = process.execPath) {
  return [
    ['Initialize pinned submodules', 'git', ['submodule', 'update', '--init', '--recursive']],
    ...['runtime-web', 'runtime-web/launcher', desktop].map(dir =>
      [`Install locked ${dir} dependencies`, 'bun', ['install', '--frozen-lockfile', '--cwd', dir]]),
    ['Windows desktop suite (includes release identity tests)', node,
      ['--test', '--test-concurrency=1', 'tests/*.test.cjs'], desktop],
    ['Build the headless sidecar', 'cargo', ['build', '--release', '--locked', '--manifest-path', headless]],
    ['Package the Windows release', 'bun', ['run', '--cwd', desktop, 'package:win']],
  ];
}

function git(root, args) {
  return capture('git', args, root, { ...process.env, GIT_OPTIONAL_LOCKS: '0' });
}

export function assertSource(root, sha, { clean = false, afterBuild = false } = {}) {
  if (!sha40.test(sha)) throw new Error('--source must be the full lowercase Git commit SHA');
  const top = fs.realpathSync(git(root, ['rev-parse', '--show-toplevel']));
  if (path.relative(top, root)) throw new Error('--root must name the root of the build checkout');
  if (git(root, ['rev-parse', 'HEAD']) !== sha) throw new Error(`Build checkout is not at ${sha}`);
  if (!clean) return;
  const args = ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none'];
  if (afterBuild) args.push('--', '.', ':(top,exclude)desktop-electron/dist');
  if (git(root, args)) throw new Error('The build checkout has uncommitted files; use a clean release worktree');
}

/**
 * The release's own submodules, as the workflow checks them out (`submodules: true`). Not recursive:
 * agent-orchestrator names a private module Git is told never to fetch (`update = none`), which is
 * always listed as missing. A nested module that is off its pin still makes assertSource's checkout dirty.
 */
export function pinnedModules(root) {
  const modules = git(root, ['submodule', 'status']);
  if (modules.split(/\r?\n/).some(line => /^[+\-U]/.test(line))) {
    throw new Error('A submodule does not match the pinned release source');
  }
}

function safeStorage(directory) {
  if (!directory || !path.isAbsolute(directory)) throw new Error('Build storage must be an absolute directory');
  const real = fs.realpathSync(directory);
  if (!fs.statSync(real).isDirectory() || !/^[A-Z]:[\\/]/i.test(real) || /^C:/i.test(real)) {
    throw new Error('Build storage must resolve to a local directory off C:');
  }
  return real;
}

function childFolder(root, name) {
  const folder = path.join(root, name);
  if (!fs.existsSync(folder)) fs.mkdirSync(folder);
  const real = safeStorage(folder);
  if (path.relative(folder, real)) throw new Error(`Build directory must not redirect: ${folder}`);
  return real;
}

/**
 * A throwaway Windows profile, laid out as Windows lays out a real one. Programs that ask Windows for
 * these folders, rather than reading APPDATA, get USERPROFILE\AppData, or nothing when it is missing:
 * Chrome then cannot tell a test's profile from its own default one, and refuses to be driven.
 */
export function windowsProfile(root) {
  const profile = childFolder(root, 'profile');
  const appData = childFolder(profile, 'AppData');
  return {
    HOME: profile, USERPROFILE: profile,
    APPDATA: childFolder(appData, 'Roaming'), LOCALAPPDATA: childFolder(appData, 'Local'),
  };
}

function ensureSpace(...dirs) {
  for (const dir of dirs) {
    const { bavail, bsize } = fs.statfsSync(dir);
    if (bavail * bsize < minFree) throw new Error(`Less than 3 GiB free at ${dir}; release build not safe`);
  }
}

async function hashFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || !stat.size) throw new Error(`Not a nonempty regular file: ${file}`);
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function checksumEntries(text) {
  const entries = new Map();
  for (const line of text.trim().split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})  ([A-Za-z0-9][A-Za-z0-9_.-]*)$/.exec(line);
    if (!match || entries.has(match[2])) throw new Error('Invalid or duplicate release checksum entry');
    entries.set(match[2], match[1]);
  }
  return entries;
}

function portableIdentity(zip, env) {
  const members = capture('tar.exe', ['-tf', zip], undefined, env).split(/\r?\n/);
  const receipts = members.filter(name => /(?:^|\/)resources\/coding-tools\/package-manifest\.json$/.test(name));
  if (receipts.length !== 1 || receipts[0].startsWith('-') || receipts[0].split('/').includes('..')) {
    throw new Error('Expected one packaged source manifest in the portable ZIP');
  }
  return JSON.parse(capture('tar.exe', ['-xOf', zip, receipts[0]], undefined, env));
}

export async function verifyWindowsArtifacts(directory, {
  version, source, parseManifest, packAssetName, readIdentity = portableIdentity,
}) {
  const prefix = `Coding.Tools_${version}_win_x64`;
  const installer = `${prefix}.exe`;
  const portable = `${prefix}_portable.zip`;
  const updateFile = `${prefix}_update.json`;
  const sumsPath = path.join(directory, 'SHA256SUMS.txt');
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  if (entries.some(entry => !entry.isFile())) throw new Error('Only regular release files are allowed in artifacts');
  const update = parseManifest(fs.readFileSync(path.join(directory, updateFile), 'utf8'), { version, tag: 'win_x64' });
  const packNames = update.packs.map(pack => packAssetName(version, 'win_x64', pack.name));
  const required = [installer, portable, updateFile, ...packNames];
  const allowed = new Set([...required, 'SHA256SUMS.txt', `${installer}.blockmap`, `${prefix}.zip.blockmap`]);
  const names = new Set(entries.map(entry => entry.name));
  if (!packNames.length || required.some(name => !names.has(name)) || [...names].some(name => !allowed.has(name))) {
    throw new Error('Windows release assets are missing or contain unexpected files');
  }
  const originalSums = fs.readFileSync(sumsPath, 'utf8');
  const listed = checksumEntries(originalSums);
  if ([...listed.keys()].some(name => !required.includes(name)) || required.slice(1).some(name => !listed.has(name))) {
    throw new Error('SHA256SUMS.txt does not cover exactly the expected release assets');
  }
  for (const [index, name] of packNames.entries()) {
    if (listed.get(name) !== update.packs[index].sha256 || fs.statSync(path.join(directory, name)).size !== update.packs[index].size) {
      throw new Error(`Update pack metadata does not match ${name}`);
    }
  }
  let installerDigest;
  for (const name of required) {
    const digest = await hashFile(path.join(directory, name));
    if (!listed.has(name) && name === installer) installerDigest = digest;
    else if (listed.get(name) !== digest) throw new Error(`Release checksum mismatch: ${name}`);
  }
  const receipt = await readIdentity(path.join(directory, portable));
  if (receipt.schema !== 1 || receipt.source?.sha !== source || receipt.product?.name !== 'Coding Tools'
    || receipt.product?.version !== version || receipt.product?.platform !== 'win32' || receipt.product?.arch !== 'x64') {
    throw new Error('Portable ZIP source, version, or platform does not match the release');
  }
  if (installerDigest) {
    fs.appendFileSync(sumsPath, `${originalSums.endsWith('\n') ? '' : '\n'}${installerDigest}  ${installer}\n`);
  }
  return [...required, 'SHA256SUMS.txt'];
}

function checkVersion(command, args, pattern, root, env) {
  const found = capture(command, args, root, env);
  if (!pattern.test(found)) throw new Error(`Wrong ${command} version for this release: ${found}`);
}

export function runSteps(steps, run) {
  for (const [label, command, args, subdir] of steps) {
    const result = run(command, args, subdir);
    if (result.error) throw new Error(`${label}: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`${label} failed (${result.signal ?? result.status ?? 'no exit code'})`);
  }
}

async function buildRelease({ root, storage, source, version, pins, tunnelArchive, steps }) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This command packages Windows x64 on a native Windows host');
  safeStorage(root);
  const cache = safeStorage(storage);
  const scratchParent = childFolder(root, 'aiTemp');
  ensureSpace(root, cache);
  const lock = path.join(cache, 'windows-release.lock');
  try { fs.mkdirSync(lock); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`A local release owns ${lock}; check the owner before clearing any stale lock`);
  }
  try {
    assertSource(root, source, { clean: true });
    const headlessRoot = path.join(root, path.dirname(headless));
    for (const name of [desktop, 'runtime-web', 'runtime-web/launcher', path.dirname(headless)]) {
      const dir = path.join(root, name);
      if (path.relative(dir, safeStorage(dir))) throw new Error(`Build source must not redirect: ${dir}`);
      const modules = path.join(dir, 'node_modules');
      if (fs.existsSync(modules)) safeStorage(modules);
    }
    const artifacts = path.join(root, artifactsPath);
    if (fs.existsSync(artifacts) && (fs.lstatSync(artifacts).isSymbolicLink() || fs.readdirSync(artifacts).length)) {
      throw new Error(`Prior artifacts at ${artifacts}; use a clean checkout or preserve them before packaging`);
    }
    if (!process.env.RUSTUP_HOME) throw new Error('Set RUSTUP_HOME to the existing off-C Rust toolchain directory');
    const rustup = safeStorage(process.env.RUSTUP_HOME);
    const scratch = fs.mkdtempSync(path.join(scratchParent, 'windows-release-'));
    const coreHome = childFolder(scratch, 'core-home');
    const launcherData = childFolder(scratch, 'launcher-data');
    const env = { ...process.env };
    const overrides = {
      SOURCE_SHA: source, TMPDIR: scratch, TMP: scratch, TEMP: scratch,
      // Scratch is inside the checkout: a test's folder that is no repository must not find this one.
      GIT_CEILING_DIRECTORIES: scratch,
      ...windowsProfile(scratch),
      NODE_COMPILE_CACHE: childFolder(cache, 'node-cache'),
      NPM_CONFIG_CACHE: childFolder(cache, 'npm-cache'), BUN_INSTALL_CACHE_DIR: childFolder(cache, 'bun-cache'),
      ELECTRON_CACHE: childFolder(cache, 'electron-cache'), ELECTRON_BUILDER_CACHE: childFolder(cache, 'electron-builder-cache'),
      CARGO_HOME: childFolder(cache, 'cargo-home'), CARGO_TARGET_DIR: childFolder(headlessRoot, 'target'),
      RUSTUP_HOME: rustup, RUSTUP_TOOLCHAIN: pins.rust, RUSTUP_AUTO_INSTALL: '0',
      GOPATH: childFolder(cache, 'go'), GOCACHE: childFolder(cache, 'go-build-cache'), GOMODCACHE: childFolder(cache, 'go-module-cache'),
      GOTMPDIR: scratch, GOENV: 'off', GOTOOLCHAIN: 'local', GOTELEMETRY: 'off', PYTHONDONTWRITEBYTECODE: '1',
      CODING_TOOLS_HOME: coreHome, CODEX_CHATGPT_WEB_HOME: coreHome,
      CODING_TOOLS_LAUNCHER_DATA_DIR: launcherData, CODEX_WEB_GPT_LAUNCHER_DATA_DIR: launcherData,
      CODEX_HOME: childFolder(scratch, 'codex-home'), GIT_TERMINAL_PROMPT: '0',
    };
    const replaced = new Set([...Object.keys(overrides), 'GH_TOKEN', 'GITHUB_TOKEN', 'NODE_PATH',
      'CODING_TOOLS_HEADLESS_BINARY', 'CODING_TOOLS_PACKAGE_PLATFORM', 'CODING_TOOLS_PACKAGE_ARCH']);
    for (const name of Object.keys(env)) if (replaced.has(name.toUpperCase())) delete env[name];
    Object.assign(env, overrides);
    os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    const toolVersion = value => value.replaceAll('.', '\\.');
    if (Number(process.versions.node.split('.')[0]) < Number(pins.node)) throw new Error(`Node ${pins.node} or newer is required`);
    checkVersion('bun', ['--version'], new RegExp(`^${toolVersion(pins.bun)}$`), root, env);
    checkVersion('go', ['version'], new RegExp(`^go version go${toolVersion(pins.go)} windows/amd64$`), root, env);
    checkVersion('rustc', ['--version'], new RegExp(`^rustc ${toolVersion(pins.rust)} `), root, env);
    const run = (command, args, subdir) => {
      console.log(`> ${command} ${args.join(' ')}`);
      const stepEnv = subdir === desktop
        ? { ...env, NODE_PATH: path.join(root, desktop, 'tests', 'support', 'electron-stub') }
        : env;
      return spawnSync(command, args, { cwd: path.join(root, subdir ?? ''), env: stepEnv, stdio: 'inherit', windowsHide: true });
    };
    let archive = tunnelArchive ? path.resolve(root, tunnelArchive) : path.join(cache, pins.tunnelArchive);
    if (!tunnelArchive && !fs.existsSync(archive)) {
      const pending = path.join(scratch, pins.tunnelArchive);
      runSteps([['Fetch the pinned tunnel-client archive', 'curl.exe',
        ['--fail', '--location', '--proto', '=https', '--tlsv1.2', '--retry', '2', '--connect-timeout', '30', '--output', pending, `${pins.tunnelUrl}/${pins.tunnelArchive}`]]], run);
      archive = pending;
    }
    if (await hashFile(archive) !== pins.tunnelSha) throw new Error('Tunnel-client archive checksum mismatch');
    env.CODING_TOOLS_TUNNEL_CLIENT_ARCHIVE = archive;
    runSteps(steps.slice(0, 1), run);
    pinnedModules(root);
    runSteps(steps.slice(1, -1), run);
    ensureSpace(root, cache);
    assertSource(root, source, { clean: true });
    runSteps(steps.slice(-1), run);
    assertSource(root, source, { clean: true, afterBuild: true });
    pinnedModules(root);
    const contract = require(path.join(root, desktop, 'electron', 'app-update.cjs'));
    const assets = await verifyWindowsArtifacts(artifacts, {
      ...contract, version, source, readIdentity: zip => portableIdentity(zip, env),
    });
    console.log(JSON.stringify({ verification: 'local-windows', source, version, artifacts, assets }, null, 2));
  } finally {
    fs.rmdirSync(lock);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    root: { type: 'string', default: currentRoot }, source: { type: 'string' },
    storage: { type: 'string' }, 'tunnel-archive': { type: 'string' },
    plan: { type: 'boolean' }, build: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: node scripts/release/local-windows-release.mjs --source FULL_SHA [--root CHECKOUT]\n  --plan (default): print the steps without executing them.\n  --build --storage SAFE_DIRECTORY [--tunnel-archive ZIP]: run the local Windows build.');
    return;
  }
  if (values.build && values.plan) throw new Error('Use either --plan or --build, not both');
  const root = fs.realpathSync(values.root);
  const source = values.source;
  assertSource(root, source);
  const fromGit = name => git(root, ['show', `${source}:${name}`]);
  const { version } = JSON.parse(fromGit(`${desktop}/package.json`));
  if (typeof version !== 'string' || !versionPattern.test(version)) throw new Error('Invalid release version');
  if (!fromGit(`docs/releases/v${version}.md`)) throw new Error('The pinned release has no notes');
  const pins = workflowPins(fromGit(workflow));
  const steps = windowsSteps();
  if (!values.build) {
    console.log(JSON.stringify({ mode: 'plan', source, version, pins, checks: steps.map(([step, command, args, dir]) => ({ step, command, args, cwd: dir ?? '.' })),
      artifacts: artifactsPath, note: 'No checks run; no GitHub Actions, publication, or installation.' }, null, 2));
    return;
  }
  await buildRelease({ root, storage: values.storage, source, version, pins, tunnelArchive: values['tunnel-archive'], steps });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
