import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { acquireGraphWriter, withGraphWriter, inspectIndex, parserSettings, resolveCli, runGraphCheck, validateResult } from './gitnexus-check.mjs';

function fixture(t) {
  const parent = path.resolve(import.meta.dirname, '../aiTemp');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, 'gitnexus test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'checkout');
  const home = path.join(root, 'registry');
  const storage = path.join(root, 'index');
  for (const dir of [repo, home, storage]) mkdirSync(dir);
  const head = 'a'.repeat(40);
  const files = ['change.cjs'];
  const meta = {
    repoPath: repo, storagePath: storage, lastCommit: head, runnerIdentity: { cliVersion: '1.6.12' },
    capabilities: { graph: { status: 'available' } }, stats: { nodes: 8 },
    fileHashes: { 'change.cjs': createHash('sha256').update('v1').digest('hex') },
    indexCoverage: { dirtyPaths: files },
  };
  const save = () => writeFileSync(path.join(storage, 'gitnexus.json'), JSON.stringify(meta));
  save();
  writeFileSync(path.join(home, 'registry.json'), JSON.stringify([{ path: repo, storagePath: storage, lastCommit: head }]));
  writeFileSync(path.join(storage, 'lbug'), 'not empty');
  writeFileSync(path.join(repo, files[0]), 'v1');
  return { root, repo, home, storage, meta, save, check: (changes = {}) =>
    inspectIndex({ repo, storage, home }, { head, files, ...changes }) };
}

const success = stdout => ({ status: 0, stdout, stderr: '' });

test('skips a broken preferred runner but never silently replaces an explicit override', t => {
  const { root } = fixture(t);
  const paths = ['.tools/gitnexus-pinned', '.'].map(dir => path.join(root, dir, 'node_modules/gitnexus/dist/cli/index.js'));
  for (const file of paths) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '');
  }
  const probe = file => file === paths[0] ? { status: 1, stderr: 'Cannot find package commander' } : success('1.6.12\n');
  assert.equal(resolveCli(root, undefined, probe), paths[1]);
  assert.throws(() => resolveCli(root, paths[0], probe), /commander/);
  assert.throws(() => resolveCli(root, undefined, () => success('1.6.9')), /No working GitNexus/);
});

test('metadata alone, an empty DB, or a missing registry cannot certify a graph', t => {
  const { storage, home, check } = fixture(t);
  assert.equal(check(), null);
  rmSync(path.join(home, 'registry.json'));
  assert.equal(check(), 'missing registration');
  writeFileSync(path.join(storage, 'lbug'), '');
  assert.equal(check(), 'missing database');
  rmSync(path.join(storage, 'lbug'));
  assert.equal(check(), 'missing database');
  rmSync(path.join(storage, 'gitnexus.json'));
  assert.equal(check(), 'missing metadata');
});

test('stale and interrupted graphs require refresh, but foreign ownership stops the writer', t => {
  const { meta, save, check } = fixture(t);
  assert.match(check({ head: 'b'.repeat(40) }), /stale/);
  meta.lastCommit = '';
  save();
  assert.match(check(), /unfinished/);
  meta.repoPath = path.join(meta.repoPath, 'sibling');
  save();
  assert.throws(check, /refusing to overwrite/);
});

test('checks actual bytes for edited, newly staged, and reverted sources at the same HEAD', t => {
  const { repo, check } = fixture(t);
  assert.equal(check(), null);
  writeFileSync(path.join(repo, 'added.ts'), 'new');
  assert.match(check({ files: ['added.ts'] }), /added.ts/);
  writeFileSync(path.join(repo, 'change.cjs'), 'v2');
  assert.match(check(), /change.cjs/);
  assert.match(check({ files: [] }), /change.cjs/);
});

test('rejects a wrong-worktree zero, mismatched counts and incomplete listings even on exit zero', () => {
  const check = output => validateResult('detect-changes', success(output), ['a.js']);
  for (const text of ['No changes detected.', 'Changes: 2 files, 3 symbols', 'Changes: 1 files, 0 symbols', 'PARTIAL RESULT: error',
    'LISTING CAPPED: counts complete', 'Diff touched 1 file(s) but no indexed symbols overlap those hunks', '']) {
    assert.throws(() => check(text));
  }
  assert.equal(check('Changes: 1 files, 34 symbols\n... and 19 more'), 'Changes: 1 files, 34 symbols\n... and 19 more');
  assert.equal(validateResult('detect-changes', success('No changes detected.'), []), 'No changes detected.');
});

test('does not certify a partial result on stderr or confuse documentation with missing source symbols', () => {
  const result = success('Changes: 1 files, 2 symbols');
  for (const stderr of ['PARTIAL RESULT: failed query', 'LISTING CAPPED: details missing']) {
    assert.throws(() => validateResult('detect-changes', { ...result, stderr }, ['a.js']), /Incomplete/);
  }
  const docs = 'Changes: 1 files, 0 symbols';
  assert.equal(validateResult('detect-changes', success(docs), ['README.md']), docs);
});

test('detects omitted hunk symbols even when the file count and all reported flags look clean', async () => {
  const { coverageGap } = await import('./gitnexus-check-changes.mjs');
  const hunks = new Map([['a.js', [3]], ['b.js', [8]], ["user's file.js", [1]]]);
  const report = { summary: { changed_files: 3, changed_count: 1 }, changed_symbols: [{ id: 'shown' }] };
  const backend = { async executeCypher(repo, statement, params) {
    assert.equal(repo, 'worktree');
    assert.ok(!statement.includes("user's file.js"));
    assert.deepEqual(Object.values(params), [...hunks.keys()]);
    return [
      { file: 'a.js', id: 'shown', lo: 1, hi: 5 },
      { file: 'b.js', id: 'missing', lo: 8, hi: 9 },
      { file: "user's file.js", id: 'untouched', lo: 2, hi: 9 },
    ];
  } };
  const check = () => coverageGap(backend, 'worktree', report, hunks, ([line], lo, hi) => lo <= line && line <= hi);
  assert.match(await check(), /b\.js/);
  report.changed_symbols.push({ id: 'missing' });
  assert.match(await check(), /count/);
  report.summary.changed_count++;
  assert.equal(await check(), null, 'a comment outside every symbol does not require an invented match');
  report.changed_symbols.push({ id: 'extra' });
  report.summary.changed_count++;
  assert.match(await check(), /unexpected/);
  backend.executeCypher = async () => ({ error: 'graph unavailable' });
  await assert.rejects(check, /graph unavailable/);
});

test('preserves risk and refuses errors, partial impact and interrupted processes', () => {
  const impact = { target: { name: 'check' }, risk: 'UNKNOWN' };
  const check = data => validateResult('impact', success(JSON.stringify(data)), []);
  for (const risk of ['UNKNOWN', 'CRITICAL', 'HIGH']) assert.equal(JSON.parse(check({ ...impact, risk })).risk, risk);
  for (const field of ['error', 'partial', 'truncated']) assert.throws(() => check({ ...impact, [field]: true }));
  assert.throws(() => check({ ...impact, pagination: { limit: 1000, truncated: true } }), /Incomplete/);
  assert.throws(() => validateResult('impact', { status: null, signal: 'SIGTERM', stdout: '', stderr: '' }, []), /SIGTERM/);
});

test('waits without hammering the native lock and still requires a verified acquisition', async t => {
  const lock = path.join(fixture(t).root, 'fake-writer');
  writeFileSync(lock, 'held');
  class Busy extends Error {}
  let attempts = 0, polls = 0;
  const release = () => {};
  const locks = { FileLockBusyError: Busy, acquireFileLock: async file => {
    assert.equal(file, lock);
    if (++attempts < 3) throw new Busy();
    return release;
  } };
  const unlock = await acquireGraphWriter(lock, locks, async ms => {
    assert.equal(ms, 2000);
    if (++polls === 17) rmSync(lock);
  });
  assert.equal(attempts, 3, 'periodic stale check and prompt acquisition after release');
  assert.equal(polls, 17);
  assert.equal(unlock, release);
  locks.acquireFileLock = async () => { throw new Error('permission denied'); };
  await assert.rejects(acquireGraphWriter(lock, locks), /permission denied/);
});

test('concurrent checks share a checkout refresh, serialize writers and release both locks on errors', async t => {
  const { root, storage } = fixture(t);
  const held = new Set(), fresh = new Set();
  const writer = path.join(root, 'writer.lock');
  let entries = 0, active = 0;
  class Busy extends Error {}
  const locks = { FileLockBusyError: Busy, acquireFileLock: async file => {
    if (held.has(file)) throw new Busy();
    held.add(file);
    writeFileSync(file, 'held');
    if (file === writer) entries++;
    return () => { held.delete(file); rmSync(file); };
  } };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const check = index => withGraphWriter(root, index, locks, () => !fresh.has(index), async () => {
    assert.equal(++active, 1);
    await tick();
    fresh.add(index);
    active--;
  }, tick);
  await Promise.all([check(storage), check(storage), check(storage + '-other')]);
  assert.equal(entries, 2);
  assert.equal(fresh.size, 2);
  await assert.rejects(withGraphWriter(root, storage, locks, () => true, async () => { throw new Error('failed rebuild'); }, tick), /failed rebuild/);
  assert.equal(held.size, 0);
});

test('without spare memory small refreshes can overlap, but only one large refresh can run and a checkout never races itself', async t => {
  const { root, storage, repo } = fixture(t);
  const large = path.join(root, 'large');
  mkdirSync(large);
  writeFileSync(path.join(large, 'untracked.js'), Buffer.alloc(2 * 1024 * 1024 + 1));
  const held = new Set(), running = new Set(), fresh = new Set();
  const writer = path.join(root, 'writer.lock'), small = path.join(root, 'small-writer.lock');
  let peak = 0, heavy = 0, builds = 0;
  class Busy extends Error {}
  const locks = { FileLockBusyError: Busy, acquireFileLock: async file => {
    if (held.has(file)) throw new Busy();
    held.add(file);
    writeFileSync(file, 'held');
    return () => { held.delete(file); rmSync(file); };
  } };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const check = (name, checkout) => withGraphWriter(root, storage + name, locks, () => !fresh.has(name), async () => {
    assert.ok(!running.has(name));
    builds++;
    running.add(name);
    if (checkout === large) assert.equal(++heavy, 1);
    peak = Math.max(peak, running.size);
    if (running.size === 2) assert.ok(held.has(writer) && held.has(small));
    await tick();
    fresh.add(name);
    running.delete(name);
    if (checkout === large) heavy--;
  }, { repo: checkout, wait: tick, free: () => 0 });
  await Promise.all([check('a', large), check('b', large), check('c', repo), check('c', repo)]);
  assert.equal(peak, 2);
  assert.equal(builds, 3);
  assert.equal(held.size, 0);
  peak = 0;
  await Promise.all([check('d', repo), check('e', repo), check('f', repo)]);
  assert.equal(peak, 2);
  assert.equal(held.size, 0);
});

test('large refreshes of different checkouts overlap as far as free memory allows, and never on one index', async t => {
  const { root, storage } = fixture(t);
  const GiB = 1024 ** 3;
  class Busy extends Error {}
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const peakWith = async (free, names) => {
    const held = new Set(), running = new Set(), fresh = new Set();
    let peak = 0, builds = 0;
    const locks = { FileLockBusyError: Busy, acquireFileLock: async file => {
      if (held.has(file)) throw new Busy();
      held.add(file);
      writeFileSync(file, 'held');
      return () => { held.delete(file); rmSync(file); };
    } };
    await Promise.all(names.map(name => withGraphWriter(root, storage + name, locks, () => !fresh.has(name), async () => {
      assert.ok(!running.has(name), 'one index, one writer');
      builds++;
      running.add(name);
      peak = Math.max(peak, running.size);
      for (let i = 0; i < 40; i++) await tick();
      fresh.add(name);
      running.delete(name);
    }, { free: () => free, wait: tick })));
    assert.equal(held.size, 0, 'every slot is given back');
    assert.equal(builds, new Set(names).size, 'a checkout someone else just refreshed is not refreshed again');
    return peak;
  };
  const names = ['a', 'b', 'c', 'd', 'e', 'a', 'b'];
  assert.equal(await peakWith(0, names), 1, 'the memory could not be read, or there is none to spare');
  assert.equal(await peakWith(7 * GiB, names), 1);
  assert.equal(await peakWith(8 * GiB, names), 2);
  assert.equal(await peakWith(12 * GiB, names), 3);
  assert.equal(await peakWith(200 * GiB, names), 3, 'one shared disk: never more than three');
});

test('a small refresh cannot ignore a lock error or use its old size after queueing', async t => {
  const { root, storage, repo } = fixture(t);
  const writer = path.join(root, 'writer.lock'), small = path.join(root, 'small-writer.lock');
  const checkout = `${storage}.refresh.lock`;
  const held = new Set();
  class Busy extends Error {}
  let denied = true, busy = true;
  const locks = { FileLockBusyError: Busy, acquireFileLock: async file => {
    if (file === small && denied) throw new Error('permission denied');
    if (file !== checkout && busy) throw new Busy();
    held.add(file);
    return () => held.delete(file);
  } };
  const run = () => withGraphWriter(root, storage, locks, () => true, async () => {
    assert.deepEqual(held, new Set([checkout, writer]));
    throw new Error('rebuild failed');
  }, { repo, free: () => 0, wait: async () => {
    writeFileSync(path.join(repo, 'extra.ts'), Buffer.alloc(2 * 1024 * 1024 + 1));
    rmSync(small);
    busy = false;
  } });
  await assert.rejects(run(), /permission denied/);
  assert.equal(held.size, 0);
  denied = false;
  for (const file of [writer, small]) writeFileSync(file, 'held');
  await assert.rejects(run(), /rebuild failed/);
  assert.equal(held.size, 0);
});

test('the direct CLI bounds parser startup, prefetch and idle time without shrinking file coverage', () => {
  const settings = parserSettings({});
  assert.equal(settings.GITNEXUS_WORKER_READY_TIMEOUT_MS, '60000');
  assert.equal(settings.GITNEXUS_WORKER_SUB_BATCH_TIMEOUT_MS, '180000');
  assert.equal(settings.GITNEXUS_PARSE_CHUNK_CONCURRENCY, '1');
  assert.equal(settings.GITNEXUS_PARSE_ROUND_BYTES, '1048576');
  assert.equal(settings.GITNEXUS_MAX_FILE_SIZE, '1024');
  const overrides = { GITNEXUS_MAX_FILE_SIZE: '1536', GITNEXUS_WORKER_READY_TIMEOUT_MS: '90000', GITNEXUS_WORKER_SUB_BATCH_TIMEOUT_MS: '220000' };
  assert.deepEqual(parserSettings(overrides), { ...settings, ...overrides });
});

test('rejects unsupported scopes or commands instead of weakening the gate', async () => {
  await assert.rejects(runGraphCheck(['detect-changes', '--scope', 'unstaged']), /Usage/);
  await assert.rejects(runGraphCheck(['impact']), /Usage/);
  await assert.rejects(runGraphCheck(['clean']), /Usage/);
});
