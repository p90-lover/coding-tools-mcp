import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { inspectIndex, resolveCli, runGraphCheck, validateResult } from './gitnexus-check.mjs';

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
  for (const text of ['No changes detected.', 'Changes: 2 files, 3 symbols', 'PARTIAL RESULT: error',
    'LISTING CAPPED: counts complete', 'Diff touched 1 file(s) but no indexed symbols overlap those hunks', '']) {
    assert.throws(() => check(text));
  }
  assert.equal(check('Changes: 1 files, 34 symbols\n... and 19 more'), 'Changes: 1 files, 34 symbols\n... and 19 more');
  assert.equal(validateResult('detect-changes', success('No changes detected.'), []), 'No changes detected.');
});

test('preserves risk and refuses errors, partial impact and interrupted processes', () => {
  const impact = { target: { name: 'check' }, risk: 'UNKNOWN' };
  const check = data => validateResult('impact', success(JSON.stringify(data)), []);
  for (const risk of ['UNKNOWN', 'CRITICAL', 'HIGH']) assert.equal(JSON.parse(check({ ...impact, risk })).risk, risk);
  for (const field of ['error', 'partial', 'truncated']) assert.throws(() => check({ ...impact, [field]: true }));
  assert.throws(() => validateResult('impact', { status: null, signal: 'SIGTERM', stdout: '', stderr: '' }, []), /SIGTERM/);
});

test('rejects unsupported scopes or commands instead of weakening the gate', async () => {
  await assert.rejects(runGraphCheck(['detect-changes', '--scope', 'unstaged']), /Usage/);
  await assert.rejects(runGraphCheck(['impact']), /Usage/);
  await assert.rejects(runGraphCheck(['clean']), /Usage/);
});
