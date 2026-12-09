#!/usr/bin/env node
/** Read-only fingerprint checkpoints and regression localization. Never restores or mutates a memory store. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const FILES = ['entries.jsonl', 'edges.jsonl', 'aliases.jsonl', '.chat-alias.json', 'rules.md', 'governance.db', 'governance.db-wal'];
export function checkpoint(memoryDir, evalReport) {
  if (!existsSync(resolve(memoryDir, 'entries.jsonl'))) throw Error('entries.jsonl missing');
  const before = FILES.map((name) => {
    const file = resolve(memoryDir, name);
    return existsSync(file) ? [name, statSync(file).size, statSync(file).mtimeMs] : [name, null, null];
  });
  const files = Object.fromEntries(FILES.map((name) => {
    const file = resolve(memoryDir, name);
    return [name, existsSync(file) ? hash(readFileSync(file)) : null];
  }));
  const rows = readFileSync(resolve(memoryDir, 'entries.jsonl'), 'utf8').split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
  const ids = new Set();
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) throw Error('missing-or-duplicate-entry-id');
    ids.add(row.id);
  }
  const after = FILES.map((name) => {
    const file = resolve(memoryDir, name);
    return existsSync(file) ? [name, statSync(file).size, statSync(file).mtimeMs] : [name, null, null];
  });
  if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('memory-changed-during-checkpoint');
  return { version: 1, kind: 'diagnostic-fingerprint-checkpoint', restorable: false, createdAt: new Date().toISOString(),
    consistency: 'best-effort stat checks; not a transaction or database backup', files,
    entries: rows.map((entry) => ({ id: entry.id, rev: entry.rev ?? 1, state: entry.state ?? 'active', hash: hash(JSON.stringify(entry)) })).sort((a, b) => a.id.localeCompare(b.id)),
    evaluation: evalReport ? { fixturesHash: evalReport.fixturesHash, systemHash: evalReport.systemHash,
      provider: evalReport.provider, sourceHashes: evalReport.sourceHashes } : null };
}

export function diffCheckpoints(before, after) {
  if (before.version !== 1 || after.version !== 1 || before.kind !== after.kind) throw Error('checkpoint-schema-mismatch');
  const a = new Map(before.entries.map((entry) => [entry.id, entry]));
  const b = new Map(after.entries.map((entry) => [entry.id, entry]));
  return { added: [...b.keys()].filter((id) => !a.has(id)), removed: [...a.keys()].filter((id) => !b.has(id)),
    changed: [...b.keys()].filter((id) => a.has(id) && a.get(id).hash !== b.get(id).hash),
    changedFiles: [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter((name) => before.files[name] !== after.files[name]) };
}

export function bisectEvaluations(reports, caseId) {
  if (reports.length < 2) throw Error('at-least-two-evaluation-reports-required');
  const first = reports[0];
  const key = (report) => JSON.stringify([report.fixturesHash, report.systemHash, report.provider]);
  if (reports.some((report) => key(report) !== key(first))) throw Error('not-comparable: fixtures, prompt or provider differ');
  const results = reports.map((report) => report.results.find((row) => row.id === caseId));
  if (results.some((row) => !row || row.status !== 'completed' || typeof row.score?.passed !== 'boolean')) {
    return { mode: 'inconclusive', reason: 'missing-case-or-infrastructure-error', firstFailingIndex: null };
  }
  const statuses = results.map((row) => row.score.passed);
  const firstFailure = statuses.indexOf(false);
  if (firstFailure < 0) return { mode: 'no-failure', firstFailingIndex: null };
  if (statuses.slice(firstFailure + 1).includes(true) || firstFailure === 0) {
    return { mode: 'linear-only', reason: 'non-monotonic-or-no-known-good-start', firstFailingIndex: firstFailure };
  }
  let low = 0, high = statuses.length - 1;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (statuses[middle]) low = middle; else high = middle;
  }
  return { mode: 'bisect-recorded-monotonic-results', firstFailingIndex: high, lastPassingIndex: low,
    note: 'localizes supplied recorded results only; does not establish causation or rerun the model' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const option = (key) => args.includes(key) ? args[args.indexOf(key) + 1] : undefined;
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  let result;
  if (args[0] === 'checkpoint' && option('--memory') && option('--out')) {
    result = checkpoint(option('--memory'), option('--eval') ? read(option('--eval')) : undefined);
    mkdirSync(dirname(resolve(option('--out'))), { recursive: true });
    writeFileSync(option('--out'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ path: resolve(option('--out')), entries: result.entries.length, restorable: false }));
  } else if (args[0] === 'diff' && args[1] && args[2]) {
    result = diffCheckpoints(read(args[1]), read(args[2])); console.log(JSON.stringify(result, null, 2));
  } else if (args[0] === 'bisect' && option('--case') && args.includes('--reports')) {
    result = bisectEvaluations(args.slice(args.indexOf('--reports') + 1).map(read), option('--case'));
    console.log(JSON.stringify(result, null, 2));
    if (result.mode === 'inconclusive') process.exitCode = 2;
  } else throw Error('usage: checkpoint --memory DIR --out FILE [--eval REPORT] | diff BEFORE AFTER | bisect --case ID --reports REPORT...');
}
