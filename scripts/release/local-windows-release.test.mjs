import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertSource, pinnedModules, runSteps, verifyWindowsArtifacts, windowsProfile, windowsSteps, workflowPins } from './local-windows-release.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('./local-windows-release.mjs', import.meta.url));
const sha = 'f'.repeat(40);
const version = '0.8.960';
const sum = bytes => createHash('sha256').update(bytes).digest('hex');
const pins = `name: release\nenv:\n  NODE_VERSION: '22'\n  BUN_VERSION: 1.4.4\n  GO_VERSION: 1.27.3\n  RUST_TOOLCHAIN: 1.98.1\n  TUNNEL_RELEASE_URL: https://github.com/openai/tunnel-client/releases/download/v0.0.16\n  TUNNEL_ARCHIVE: tunnel-client-v0.0.16-windows-amd64.zip\n  TUNNEL_ARCHIVE_SHA256: ${'a'.repeat(64)}\njobs:\n  job: build\n`;

function temporary(t) {
  const parent = path.join(repo, 'aiTemp');
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'test-local-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return fs.realpathSync(root);
}

function checkout(t) {
  const root = temporary(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  git('init', '--quiet', '--template=');
  fs.mkdirSync(path.join(root, 'desktop-electron', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs', 'releases'), { recursive: true });
  fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(root, 'desktop-electron', 'package.json'), JSON.stringify({ version }));
  fs.writeFileSync(path.join(root, 'desktop-electron', 'dist', 'generated.js'), 'baseline');
  fs.writeFileSync(path.join(root, 'docs', 'releases', `v${version}.md`), 'release notes');
  fs.writeFileSync(path.join(root, '.github', 'workflows', 'electron-windows-release.yml'), pins);
  git('add', '.');
  git('-c', 'user.name=Test Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');
  return { root, revision: git('rev-parse', 'HEAD'), git };
}

test('reads exact workflow inputs, rejecting duplicate or foreign download settings', () => {
  assert.deepEqual(workflowPins(pins.replaceAll('\n', '\r\n')), {
    node: '22', bun: '1.4.4', go: '1.27.3', rust: '1.98.1',
    tunnelUrl: 'https://github.com/openai/tunnel-client/releases/download/v0.0.16',
    tunnelArchive: 'tunnel-client-v0.0.16-windows-amd64.zip', tunnelSha: 'a'.repeat(64),
  });
  assert.throws(() => workflowPins(pins.replace('  BUN_VERSION: 1.4.4', '  BUN_VERSION: 1.4.4\n  BUN_VERSION: 2.0.0')), /invalid BUN_VERSION/);
  assert.throws(() => workflowPins(pins.replace('github.com/openai', 'example.invalid/openai')), /invalid TUNNEL_RELEASE_URL/);
});

test('accepts a nested submodule Git is told not to fetch, and rejects a module off its pin or not fetched', t => {
  const engine = checkout(t);
  // As agent-orchestrator names private/ao-cloud: a pin Git never fetches, so nothing is cloned for it.
  fs.writeFileSync(path.join(engine.root, '.gitmodules'), '[submodule "private/cloud"]\n\tpath = private/cloud\n\turl = https://example.invalid/cloud.git\n\tupdate = none\n');
  engine.git('add', '.gitmodules');
  engine.git('update-index', '--add', '--cacheinfo', `160000,${sha},private/cloud`);
  const commit = (git, message) => git('-c', 'user.name=Test Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', message);
  commit(engine.git, 'engine');
  const { root, git } = checkout(t);
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', engine.root.replaceAll('\\', '/'), 'engine');
  commit(git, 'pin the engine');
  assert.match(git('submodule', 'status', '--recursive'), new RegExp(`^-${sha} engine/private/cloud`, 'm'), 'the layout this is about');
  assert.doesNotThrow(() => pinnedModules(root));
  const inEngine = (...args) => execFileSync('git', args, { cwd: path.join(root, 'engine'), stdio: 'pipe', encoding: 'utf8' }).trim();
  commit(inEngine, 'moved');
  assert.throws(() => pinnedModules(root), /does not match the pinned release source/);
  git('submodule', '--quiet', 'deinit', '--force', 'engine');
  assert.throws(() => pinnedModules(root), /does not match the pinned release source/);
});

test('Windows itself finds the build profile folders, not only programs that read APPDATA', { skip: process.platform !== 'win32' }, t => {
  const profile = windowsProfile(temporary(t));
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase() in profile) delete env[name];
  // GetFolderPath asks Windows, as Chrome does, and answers with nothing when the folder is missing.
  const command = "[Environment]::GetFolderPath('LocalApplicationData'); [Environment]::GetFolderPath('ApplicationData')";
  const found = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
    { env: { ...env, ...profile }, encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/);
  assert.deepEqual(found, [profile.LOCALAPPDATA, profile.APPDATA]);
});

test('the explicit plan prints the real local gates but does not run them', t => {
  const { root, revision, git } = checkout(t);
  const plan = JSON.parse(execFileSync(process.execPath, [script, '--plan', '--root', root, '--source', revision], { encoding: 'utf8' }));
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.source, revision);
  assert.equal(plan.version, version);
  assert.ok(plan.checks.some(step => step.args.includes('tests/*.test.cjs')));
  assert.equal(plan.checks.at(-1).args.at(-1), 'package:win');
  assert.equal(git('status', '--porcelain'), '');
  assert.throws(() => execFileSync(process.execPath, [script, '--plan', '--build'], { stdio: 'pipe' }), /either --plan or --build/);
});

test('rejects a wrong revision, untracked input, and source edits after packaging', t => {
  const { root, revision } = checkout(t);
  assertSource(root, revision, { clean: true });
  assert.throws(() => assertSource(root, sha), /not at/);
  assert.throws(() => assertSource(root, revision.slice(0, 9)), /full lowercase/);
  fs.writeFileSync(path.join(root, 'desktop-electron', 'dist', 'generated.js'), 'rebuilt');
  assert.throws(() => assertSource(root, revision, { clean: true }), /uncommitted/);
  assertSource(root, revision, { clean: true, afterBuild: true });
  fs.writeFileSync(path.join(root, 'unexpected.txt'), 'not in git');
  assert.throws(() => assertSource(root, revision, { clean: true, afterBuild: true }), /uncommitted/);
});

test('a failed desktop check never reaches packaging', () => {
  const steps = windowsSteps('node.exe');
  const ran = [];
  assert.throws(() => runSteps(steps, (command, args, cwd) => {
    ran.push([command, args, cwd]);
    return { status: command === 'node.exe' ? 1 : 0 };
  }), /Windows desktop suite.*failed/);
  assert.equal(ran.at(-1)[0], 'node.exe');
  assert.equal(ran.at(-1)[2], 'desktop-electron');
  assert.equal(ran.some(([, args]) => args.includes('package:win')), false);
});

function artifacts(t) {
  const directory = temporary(t);
  const prefix = `Coding.Tools_${version}_win_x64`;
  const files = {
    [`${prefix}.exe`]: 'fake installer bytes',
    [`${prefix}_portable.zip`]: 'fake archive bytes',
    [`${prefix}_runtime.ctpack`]: 'fake update bytes',
  };
  const pack = files[`${prefix}_runtime.ctpack`];
  files[`${prefix}_update.json`] = JSON.stringify({ packs: [{ name: 'runtime', size: Buffer.byteLength(pack), sha256: sum(pack) }] });
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), bytes);
  const sums = path.join(directory, 'SHA256SUMS.txt');
  fs.writeFileSync(sums, Object.entries(files).filter(([name]) => !name.endsWith('.exe')).map(([name, bytes]) => `${sum(bytes)}  ${name}\n`).join(''));
  return { directory, prefix, sums, options: {
    version, source: sha, parseManifest: JSON.parse,
    packAssetName: (v, platform, name) => `Coding.Tools_${v}_${platform}_${name}.ctpack`,
    readIdentity: () => ({ schema: 1, source: { sha }, product: { name: 'Coding Tools', version, arch: 'x64', platform: 'win32' } }),
  } };
}

test('validates all release assets and records the new installer checksum exactly once', async t => {
  const { directory, prefix, sums, options } = artifacts(t);
  const files = await verifyWindowsArtifacts(directory, options);
  assert.equal(files.length, 5);
  assert.ok(files.includes(`${prefix}.exe`));
  const verified = fs.readFileSync(sums, 'utf8');
  assert.match(verified, /win_x64\.exe\r?\n/);
  await verifyWindowsArtifacts(directory, options);
  assert.equal(fs.readFileSync(sums, 'utf8'), verified);
});

test('reads the embedded package identity from a real Windows ZIP', { skip: process.platform !== 'win32' }, async t => {
  const { directory, prefix, sums, options } = artifacts(t);
  const unpacked = temporary(t);
  const relative = 'resources/coding-tools/package-manifest.json';
  const identity = path.join(unpacked, relative);
  fs.mkdirSync(path.dirname(identity), { recursive: true });
  fs.writeFileSync(identity, JSON.stringify(options.readIdentity()));
  const name = `${prefix}_portable.zip`;
  const file = path.join(directory, name);
  execFileSync('tar.exe', ['-a', '-cf', file, '-C', unpacked, relative]);
  const lines = fs.readFileSync(sums, 'utf8').trimEnd().split(/\r?\n/);
  fs.writeFileSync(sums, `${lines.filter(line => !line.endsWith(`  ${name}`)).join('\n')}\n${sum(fs.readFileSync(file))}  ${name}\n`);
  const { readIdentity, ...fromZip } = options;
  const verified = await verifyWindowsArtifacts(directory, fromZip);
  assert.ok(verified.includes(name));
});

test('refuses unexpected assets, wrong package provenance, or a changed payload without adding checksums', async t => {
  const { directory, prefix, sums, options } = artifacts(t);
  const original = fs.readFileSync(sums, 'utf8');
  const unexpected = path.join(directory, 'unrelated.zip');
  fs.writeFileSync(unexpected, 'unrelated');
  await assert.rejects(verifyWindowsArtifacts(directory, options), /unexpected files/);
  fs.unlinkSync(unexpected);
  await assert.rejects(verifyWindowsArtifacts(directory, { ...options, source: 'b'.repeat(40) }), /source, version, or platform/);
  fs.appendFileSync(path.join(directory, `${prefix}_portable.zip`), 'changed');
  await assert.rejects(verifyWindowsArtifacts(directory, options), /checksum mismatch/);
  assert.equal(fs.readFileSync(sums, 'utf8'), original);
});
