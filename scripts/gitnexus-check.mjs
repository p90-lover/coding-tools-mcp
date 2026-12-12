import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statfsSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = '1.6.12';
const MiB = 1024 * 1024;
const source = /\.(?:[cm]?[jt]sx?|go|py|rs|svelte|vue|java|cs|c|cpp|h|rb|php)$/i;
const same = (a, b) => typeof a === 'string' && path.relative(a, b) === '';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * MiB });
  if (result.status !== 0) throw result.error ?? new Error(result.stderr || 'Git failed');
  return result.stdout.trimEnd();
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function resolveCli(root, override, probe) {
  const entry = 'node_modules/gitnexus/dist/cli/index.js';
  const candidates = override ? [path.resolve(override)] : [
    path.join(root, '.tools/gitnexus-pinned', entry), path.join(root, entry),
  ];
  const failures = [];
  for (const cli of candidates) {
    if (!existsSync(cli)) continue;
    const result = probe(cli);
    if (result.status === 0 && result.stdout.trim() === VERSION) return cli;
    failures.push(`${cli}: ${result.error?.message || result.stderr || result.stdout}`);
  }
  throw new Error(`No working GitNexus ${VERSION}. See AGENTS.md for the one-time install or set GITNEXUS_CLI to its dist/cli/index.js. ${failures.join('\n')}`);
}

function snapshot(repo) {
  const head = git(repo, 'rev-parse', 'HEAD');
  const files = git(repo, 'diff', '--no-ext-diff', '--ignore-cr-at-eol', '--name-only', '-z', 'HEAD', '--').split('\0').filter(Boolean);
  return { head, files };
}

export function inspectIndex({ repo, storage, home }, { head, files }) {
  const meta = readJson(path.join(storage, 'gitnexus.json'));
  if (!meta) return 'missing metadata';
  if (!same(meta.repoPath, repo) || !same(meta.storagePath, storage)) {
    throw new Error('GitNexus index belongs to another checkout; refusing to overwrite it');
  }
  const db = statSync(path.join(storage, 'lbug'), { throwIfNoEntry: false });
  if (!db?.isFile() || !db.size) return 'missing database';
  if (meta.lastCommit !== head || meta.runnerIdentity?.cliVersion !== VERSION ||
      meta.capabilities?.graph?.status !== 'available' || !meta.stats?.nodes || !meta.fileHashes) {
    return 'stale or unfinished index';
  }
  const registry = readJson(path.join(home, 'registry.json')) ?? [];
  if (!registry.some(entry => same(entry.path, repo) && same(entry.storagePath, storage) && entry.lastCommit === head)) {
    return 'missing registration';
  }
  // A checkout can be edited, then restored, without HEAD ever moving.
  for (const file of new Set([...files, ...(meta.indexCoverage?.dirtyPaths ?? [])])) {
    if (!source.test(file)) continue;
    const abs = path.resolve(repo, file);
    const relative = path.relative(repo, abs);
    if (relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Invalid indexed path');
    const hash = existsSync(abs) ? createHash('sha256').update(readFileSync(abs)).digest('hex') : undefined;
    if (hash !== meta.fileHashes[file]) return `changed or uncovered source: ${file}`;
  }
  return null;
}

export function validateResult(command, result, files) {
  if (result.error) throw result.error;
  const text = result.stdout.trim();
  if (result.status !== 0 || !text) throw new Error(`${command} failed (${result.signal ?? result.status}): ${text}\n${result.stderr}`);
  if (command === 'impact') {
    const data = JSON.parse(text);
    if (!data.target || !data.risk || data.error || data.partial || data.truncated) throw new Error(`Incomplete impact: ${text}`);
  } else {
    // 1.6.12 prints prose for detect-changes and exits 0 even for a capped listing.
    if (/PARTIAL RESULT:|LISTING CAPPED:/.test(text)) throw new Error(`Incomplete detect-changes: ${text}`);
    const count = /^(?:Changes: (\d+) files, \d+ symbols|Diff touched (\d+) file\(s\))/.exec(text);
    if (!count && text !== 'No changes detected.') throw new Error(`Unexpected detect-changes output: ${text}`);
    if (count?.[2] && files.some(file => source.test(file))) throw new Error(`No source symbols were mapped: ${text}`);
    if (Number(count?.[1] ?? count?.[2] ?? 0) !== files.length) {
      throw new Error(`Git reports ${files.length} changed files in this checkout, but GitNexus disagrees: ${text}`);
    }
  }
  return text;
}

export async function runGraphCheck(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    repo: { type: 'string', default: '.' }, scope: { type: 'string', default: 'all' }, refresh: { type: 'boolean' },
  } });
  const [command, target] = positionals;
  if (values.scope !== 'all' || !(command === 'impact' && target && positionals.length === 2 ||
      command === 'detect-changes' && positionals.length === 1)) {
    throw new Error('Usage: node scripts/gitnexus-check.mjs (impact <symbol> | detect-changes --scope all) [--repo <checkout>] [--refresh]');
  }
  const repo = realpathSync.native(git(values.repo, 'rev-parse', '--show-toplevel'));
  const root = path.dirname(git(import.meta.dirname, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const state = path.join(root, '.tools/graph-state');
  const home = path.join(state, 'registry');
  const tmp = path.join(state, 'tmp');
  if (process.platform === 'win32' && /^c:/i.test(realpathSync.native(root))) throw new Error('Graph state must not be stored on C:');
  mkdirSync(tmp, { recursive: true });
  const env = {
    ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, GITNEXUS_LANG: 'en', GITNEXUS_HOME: home,
    GITNEXUS_STORAGE_ROOT: path.join(state, 'indexes'), GITNEXUS_CONTENT_RETENTION: 'none',
    GITNEXUS_MEMORY: 'off', GITNEXUS_LBUG_BUFFER_POOL_SIZE: String(512 * MiB),
    GITNEXUS_NO_UPDATE_NOTIFIER: '1', GITNEXUS_LBUG_EXTENSION_INSTALL: 'never',
  };
  delete env.GITNEXUS_STORAGE_PATH;
  const opts = { cwd: repo, env, encoding: 'utf8', maxBuffer: 16 * MiB };
  const cli = resolveCli(root, process.env.GITNEXUS_CLI, file =>
    spawnSync(process.execPath, [file, '--version'], { ...opts, timeout: 30000 }));
  const storageModule = name => import(pathToFileURL(path.resolve(path.dirname(cli), `../storage/${name}.js`)));
  const { storagePathFromRoot } = await storageModule('storage-resolver');
  const { acquireFileLock } = await storageModule('file-lock');
  const storage = storagePathFromRoot(env.GITNEXUS_STORAGE_ROOT, repo);
  const paths = { repo, storage, home };
  const run = args => spawnSync(process.execPath, ['--max-old-space-size=1536', cli, ...args], opts);
  const before = snapshot(repo);
  console.error(`GitNexus ${VERSION}: ${repo} @ ${before.head} (${before.files.length} tracked changes)`);
  if (command === 'detect-changes') {
    const others = git(repo, 'ls-files', '--others', '--directory', '--exclude-standard', '-z');
    if (others) {
      const warning = 'Untracked files are outside GitNexus scope all. Stage intended additions before committing.';
      if (!before.files.length) throw new Error(warning);
      console.error(warning);
    }
  }
  const reason = inspectIndex(paths, before);
  if (reason || values.refresh) {
    console.error(`Graph refresh: ${reason ?? 'requested'}; waiting for the shared writer.`);
    const unlock = await acquireFileLock(path.join(state, 'writer.lock'), { retries: 300, retryDelayMs: 2000 });
    try {
      const pending = inspectIndex(paths, before);
      if (pending || values.refresh) {
        const disk = statfsSync(state);
        if (disk.bavail * disk.bsize < 3072 * MiB) throw new Error('Less than 3 GiB free for a graph refresh. No rebuild started.');
        const args = ['analyze', repo, '--index-only', '--workers', '1', '--skip-fts', '--allow-duplicate-name'];
        if ((values.refresh && pending !== 'missing metadata') || pending === 'missing database' ||
            (!before.files.length && pending?.startsWith('changed or uncovered'))) args.push('--force');
        const built = run(args);
        if (built.error) throw built.error;
        if (built.status !== 0) throw new Error(`GitNexus analyze failed (${built.signal ?? built.status}): ${built.stdout}\n${built.stderr}`);
        const unresolved = inspectIndex(paths, before);
        if (unresolved) throw new Error(`Index incomplete after refresh: ${unresolved}`);
      }
    } finally {
      await unlock();
    }
  }
  const args = command === 'impact' ? [command, target, '--direction', 'upstream'] : [command, '--scope', 'all'];
  const query = () => run([...args, '--repo', repo]);
  let result = query();
  if (/^(PARTIAL RESULT:|LISTING CAPPED:)|"(?:partial|truncated)":\s*true/m.test(result.stdout ?? '')) {
    console.error('Incomplete graph result; retrying the same read once.');
    result = query();
  }
  const output = validateResult(command, result, before.files);
  const after = snapshot(repo);
  if (before.head !== after.head || before.files.join('\0') !== after.files.join('\0') || inspectIndex(paths, after)) {
    throw new Error('Worktree or index changed during the check. Re-run on the final diff.');
  }
  return output;
}

if (process.argv[1] && same(fileURLToPath(import.meta.url), process.argv[1])) {
  runGraphCheck(process.argv.slice(2)).then(console.log).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
