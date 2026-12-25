import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, opendirSync, readFileSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { freemem } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = '1.6.12';
const MiB = 1024 * 1024;
const EXTRA_WRITERS = 2;
// What one analysis may claim (its heap, its parse worker's and the database's buffer pool), rounded up.
const ANALYSIS_BYTES = 4096 * MiB;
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

// 1.6.12 can exit zero for an incomplete query. Keep diagnostic output out of the JSON stream.
function incomplete(result) {
  const warning = /PARTIAL RESULT:|LISTING CAPPED:|"(?:partial|truncated)":\s*true/;
  return warning.test(result.stdout) || warning.test(result.stderr);
}

export function validateResult(command, result, files) {
  if (result.error) throw result.error;
  const text = result.stdout?.trim() ?? '';
  if (result.status !== 0 || !text) throw new Error(`${command} failed (${result.signal ?? result.status}): ${text}\n${result.stderr}`);
  if (incomplete(result)) throw new Error(`Incomplete ${command}: ${text}\n${result.stderr}`);
  if (command === 'impact') {
    const data = JSON.parse(text);
    if (!data.target || !data.risk || data.error || data.partial || data.truncated) throw new Error(`Incomplete impact: ${text}`);
  } else {
    const count = /^(?:Changes: (\d+) files, (\d+) symbols|Diff touched (\d+) file\(s\))/.exec(text);
    if (!count && text !== 'No changes detected.') throw new Error(`Unexpected detect-changes output: ${text}`);
    if (count && !Number(count[2]) && files.some(file => source.test(file))) throw new Error(`No source symbols were mapped: ${text}`);
    if (Number(count?.[1] ?? count?.[3] ?? 0) !== files.length) {
      throw new Error(`Git reports ${files.length} changed files in this checkout, but GitNexus disagrees: ${text}`);
    }
  }
  return text;
}

export async function acquireGraphWriter(lock, { acquireFileLock, FileLockBusyError }, wait = delay) {
  const deadline = Date.now() + 3_600_000;
  for (;;) {
    const candidates = typeof lock === 'function' ? await lock() : [lock];
    for (const file of candidates) {
      try {
        return await acquireFileLock(file);
      } catch (error) {
        if (!(error instanceof FileLockBusyError)) throw error;
      }
    }
    const names = candidates.map(file => path.basename(file)).join(' or ');
    if (Date.now() >= deadline) throw new Error(`Graph lock ${names} still busy after 60 minutes. No analysis started; check the current job before retrying.`);
    // Every contested native attempt starts PowerShell on Windows. Poll cheaply for release;
    // only GitNexus may validate process identity and reclaim an abandoned lock.
    console.error(`Waiting for ${names}; no new analysis started.`);
    for (let i = 0; i < 15 && candidates.every(file => existsSync(file)); i++) await wait(2000);
  }
}

// A one-file diff can still trigger a full rebuild. Bound the materialized input (including
// untracked files), not the diff. GitNexus 1.6.12 walks with dot:false. Never follow junctions.
function smallRefresh(state, storage, repo) {
  const disk = statfsSync(state);
  if (disk.bavail * disk.bsize < 6144 * MiB) return false;
  if (statSync(path.join(storage, 'lbug'), { throwIfNoEntry: false })?.size > 96 * MiB) return false;
  const dirs = [repo];
  let remaining = 128, bytes = 0;
  while (dirs.length) {
    const dir = opendirSync(dirs.pop());
    try {
      for (let entry; (entry = dir.readSync());) {
        if (--remaining < 0) return false;
        if (entry.name.startsWith('.')) continue;
        const file = path.join(dir.path, entry.name);
        if (entry.isDirectory()) dirs.push(file);
        else if (!entry.isFile() || (bytes += statSync(file).size) > 2 * MiB) return false;
      }
    } finally {
      dir.closeSync();
    }
  }
  return true;
}

// Windows fails allocations at the commit limit, often with physical memory still free.
function freeCommit() {
  if (process.platform !== 'win32') return freemem();
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  return result.status === 0 ? Number(result.stdout.trim()) * 1024 || 0 : 0;
}

// The first writer always runs. Each further one needs room for itself, for every writer before it
// (one that just started has not claimed its memory yet) and as much again for everything else.
function extraWriters(state, free) {
  const disk = statfsSync(state);
  if (disk.bavail * disk.bsize < 6144 * MiB) return [];
  const count = Math.min(EXTRA_WRITERS, Math.floor(free() / ANALYSIS_BYTES) - 1);
  return Array.from({ length: Math.max(0, count) }, (_, index) => path.join(state, `writer-${index + 2}.lock`));
}

// One contender per index. Different indexes share only the registry, which the pinned repo-manager
// locks itself, so the writer locks bound memory and disk, not correctness: one writer always, up to
// two more while this PC has room, and one small checkout. Copies of this script from before the
// extra writers use writer.lock alone and keep to it.
export async function withGraphWriter(state, storage, locks, needsRefresh, rebuild, options = {}) {
  const { wait, repo, free = freeCommit } = typeof options === 'function' ? { wait: options, free: () => 0 } : options;
  const releaseCheckout = await acquireGraphWriter(`${storage}.refresh.lock`, locks, wait);
  try {
    if (!needsRefresh()) return;
    const writer = path.join(state, 'writer.lock');
    let eligible = Boolean(repo);
    const candidates = () => {
      // Only rescan a small checkout after a wait. An unreadable or changing tree uses
      // the ordinary writer; errors acquiring either lock still propagate.
      if (eligible) {
        try { eligible = smallRefresh(state, storage, repo); }
        catch (error) {
          if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EBUSY'].includes(error.code)) throw error;
          eligible = false;
        }
      }
      // Ask for the memory only when the first writer is taken.
      const extra = existsSync(writer) ? extraWriters(state, free) : [];
      return [...(eligible ? [path.join(state, 'small-writer.lock')] : []), writer, ...extra];
    };
    const releaseWriter = await acquireGraphWriter(candidates, locks, wait);
    try {
      await rebuild();
    } finally {
      await releaseWriter();
    }
  } finally {
    await releaseCheckout();
  }
}

export function parserSettings(env) {
  return {
    GITNEXUS_WORKER_READY_TIMEOUT_MS: env.GITNEXUS_WORKER_READY_TIMEOUT_MS || '60000',
    GITNEXUS_WORKER_SUB_BATCH_TIMEOUT_MS: env.GITNEXUS_WORKER_SUB_BATCH_TIMEOUT_MS || '180000',
    GITNEXUS_PARSE_CHUNK_CONCURRENCY: '1',
    GITNEXUS_PARSE_ROUND_BYTES: String(MiB),
    // The shared AO workflow source exceeds GitNexus's default 512 KiB cutoff.
    GITNEXUS_MAX_FILE_SIZE: env.GITNEXUS_MAX_FILE_SIZE || '1024',
  };
}

async function analyze(cli, args, { cwd, env }) {
  const child = spawn(process.execPath, ['--max-old-space-size=1536', cli, ...args], {
    cwd, env, stdio: ['ignore', 2, 2],
  });
  const started = Date.now();
  const report = () => console.error(`GitNexus analyzer PID ${child.pid} · ${Math.floor((Date.now() - started) / 1000)}s · ${cwd}`);
  if (child.pid) report();
  const timer = setInterval(report, 30_000);
  try {
    const [status, signal] = await once(child, 'close');
    if (status !== 0) throw new Error(`GitNexus analyze failed (${signal ?? status}). See analyzer diagnostics above.`);
  } finally {
    clearInterval(timer);
  }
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
    ...process.env, ...parserSettings(process.env), TEMP: tmp, TMP: tmp, TMPDIR: tmp, GITNEXUS_LANG: 'en', GITNEXUS_HOME: home,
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
  const locks = await storageModule('file-lock');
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
  const refresh = async (reason, force) => {
    console.error(`Graph refresh: ${reason ?? 'requested'}.`);
    await withGraphWriter(state, storage, locks, () => force || inspectIndex(paths, before), async () => {
      const current = snapshot(repo);
      if (current.head !== before.head || current.files.join('\0') !== before.files.join('\0')) {
        throw new Error('Checkout changed while waiting for the writer. No rebuild started; re-run on the final diff.');
      }
      const pending = inspectIndex(paths, before);
      if (pending || force) {
        const disk = statfsSync(state);
        if (disk.bavail * disk.bsize < 3072 * MiB) throw new Error('Less than 3 GiB free for a graph refresh. No rebuild started.');
        const args = ['analyze', repo, '--index-only', '--workers', '1', '--skip-fts', '--allow-duplicate-name'];
        if ((force && pending !== 'missing metadata') || pending === 'missing database' ||
            (!before.files.length && pending?.startsWith('changed or uncovered'))) args.push('--force');
        await analyze(cli, args, opts);
        const unresolved = inspectIndex(paths, before);
        if (unresolved) throw new Error(`Index incomplete after refresh: ${unresolved}`);
      }
    }, { repo });
  };
  const reason = inspectIndex(paths, before);
  if (reason || values.refresh) await refresh(reason, values.refresh);
  const query = () => command === 'impact'
    ? run([command, target, '--direction', 'upstream', '--repo', repo, '--limit', '1000'])
    : spawnSync(process.execPath, ['--max-old-space-size=1536', path.join(import.meta.dirname, 'gitnexus-check-changes.mjs'), cli], opts);
  let result = query();
  if (command === 'detect-changes' && result.status === 2 && !values.refresh &&
      result.stderr.includes('GitNexus symbol coverage mismatch:')) {
    if (inspectIndex(paths, before)) throw new Error('Source or index changed during coverage verification. Re-run on the final diff.');
    await refresh('symbol coverage mismatch; rebuilding once from the parse cache', true);
    result = query();
  } else if ((result.status === 0 || result.status === 1) && incomplete(result)) {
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
