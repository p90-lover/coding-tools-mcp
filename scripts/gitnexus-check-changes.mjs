import { execFileSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// GitNexus 1.6.12's batched range join can omit whole files on an incremental index
// without setting partial. Read exact file rows without that join and intersect in JS.
export async function coverageGap(backend, repo, report, hunks, overlaps) {
  const listed = new Set(report.changed_symbols.map(symbol => symbol.id));
  if (listed.size !== report.summary.changed_count || listed.size !== report.changed_symbols.length) {
    return 'changed symbol count does not match the listing';
  }
  const paths = [...hunks.keys()];
  const seen = new Set();
  for (let i = 0; i < paths.length; i += 32) {
    const params = Object.fromEntries(paths.slice(i, i + 32).map((file, n) => [`p${n}`, file]));
    const keys = Object.keys(params).map(key => `$${key}`).join(', ');
    const rows = await backend.executeCypher(repo, `MATCH (n) WHERE n.filePath IN [${keys}]
      AND NOT n.id STARTS WITH 'BasicBlock:' AND n.startLine IS NOT NULL AND n.endLine IS NOT NULL
      RETURN n.filePath AS file, n.id AS id, n.startLine AS lo, n.endLine AS hi`, params);
    if (!Array.isArray(rows)) throw new Error(rows?.error || 'Could not read indexed symbol ranges');
    for (const { file, id, lo, hi } of rows) {
      if (!overlaps(hunks.get(file), lo, hi)) continue;
      if (!listed.has(id)) return `missing changed symbol in ${file}`;
      seen.add(id);
    }
  }
  return seen.size === listed.size ? null : 'unexpected symbols outside the exact changed paths and line ranges';
}

// Use the same pinned MCP backend and formatter as the CLI, before it cuts the display to 15 rows.
async function detect(cli) {
  const load = file => import(pathToFileURL(path.resolve(path.dirname(cli), file)));
  const { LocalBackend, buildDetectChangesDiffArgs } = await load('../mcp/local/local-backend.js');
  const { parseDiffHunksResult, coalesceHunksByPath, hunksOverlapRange } = await load('../storage/git.js');
  const { formatDetectChangesResult } = await load('detect-changes-format.js');
  const repo = process.cwd();
  const backend = new LocalBackend();
  try {
    if (!await backend.init()) throw new Error('No registered GitNexus index');
    const report = await backend.callTool('detect_changes', { scope: 'all', repo, worktree: repo });
    if (report.error) throw new Error(report.error);
    if (!report.partial && !report.truncated) {
      const diff = execFileSync('git', buildDetectChangesDiffArgs('all'), { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
      const { files, unparsedGitHeaders } = parseDiffHunksResult(diff);
      if (unparsedGitHeaders) throw new Error('Cannot verify unparsed Git diff headers');
      const gap = await coverageGap(backend, repo, report, coalesceHunksByPath(files), hunksOverlapRange);
      if (gap) {
        writeSync(2, `GitNexus symbol coverage mismatch: ${gap}\n`);
        process.exitCode = 2;
        return;
      }
    }
    // The native database may intercept process.stdout while initialized.
    writeSync(1, `${formatDetectChangesResult(report)}\n`);
    if (report.partial || report.truncated) process.exitCode = 1;
  } finally {
    await backend.dispose();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await detect(process.argv[2]);
}
