#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const field = (value) => typeof value === 'string' ? value.trim() : '';
const activeState = (entry) => entry.state === undefined || entry.state === 'active';
const live = (entry) => !entry.invalid && !entry.hidden && activeState(entry);
const rootOf = (entry) => field(entry.correctedFrom) || field(entry.id);

export function diagnoseCorrections(entries) {
  const findings = [];
  const byId = new Map();
  const byRoot = new Map();
  const report = (code, entry, relatedIds = []) => findings.push({
    code, id: field(entry.id), line: entry.line, state: entry.state === undefined ? 'active' : entry.state,
    invalid: entry.invalid === true, hidden: entry.hidden === true,
    rootId: rootOf(entry), relatedIds: [...new Set(relatedIds.filter(Boolean))],
  });
  for (const entry of entries) {
    const id = field(entry.id);
    if (!id) {
      report('missing-entry-id', entry);
      continue;
    }
    const matches = byId.get(id) ?? [];
    matches.push(entry);
    byId.set(id, matches);
    const root = rootOf(entry);
    const members = byRoot.get(root) ?? [];
    members.push(entry);
    byRoot.set(root, members);
  }
  for (const [id, matches] of byId) {
    if (matches.length > 1) report('duplicate-entry-id', matches[0], [id]);
  }
  const hasLiveSuccessor = (entry) => {
    const seen = new Set([field(entry.id)]);
    let nextId = field(entry.replacedBy);
    while (nextId && !seen.has(nextId)) {
      seen.add(nextId);
      const matches = byId.get(nextId);
      if (matches?.length !== 1) return false;
      const next = matches[0];
      if (rootOf(next) !== rootOf(entry)) return false;
      if (live(next)) return true;
      nextId = field(next.replacedBy);
    }
    return false;
  };
  for (const entry of entries) {
    const correctedFrom = field(entry.correctedFrom);
    const replacement = field(entry.replacedBy);
    if (correctedFrom && !byId.has(correctedFrom)) report('missing-correction-root', entry, [correctedFrom]);
    if (correctedFrom && correctedFrom === field(entry.id)) report('self-referential-correction-root', entry, [correctedFrom]);
    if (correctedFrom && entry.invalid && activeState(entry) && !hasLiveSuccessor(entry)) {
      report('invalid-active-correction-without-live-successor', entry, [field(entry.dupOf)]);
    }
    if (replacement && !byId.has(replacement)) report('missing-replacement', entry, [replacement]);
    if (replacement && live(entry)) report('live-entry-has-replacement', entry, [replacement]);
    const replacementMatches = byId.get(replacement);
    if (replacementMatches?.length === 1) {
      const successor = replacementMatches[0];
      if (rootOf(successor) !== rootOf(entry)) report('replacement-crosses-chain', entry, [replacement]);
      if (Number.isFinite(Number(entry.rev)) && Number.isFinite(Number(successor.rev)) && Number(successor.rev) <= Number(entry.rev)) {
        report('non-increasing-replacement-revision', entry, [replacement]);
      }
    }
    const seen = new Set();
    let nextId = field(entry.id);
    while (nextId && !seen.has(nextId)) {
      seen.add(nextId);
      const matches = byId.get(nextId);
      if (matches?.length !== 1) {
        nextId = '';
        break;
      }
      nextId = field(matches[0].replacedBy);
    }
    if (nextId) report('replacement-cycle', entry, [...seen]);
  }
  for (const [root, members] of byRoot) {
    const active = members.filter(live);
    if (members.some((entry) => field(entry.correctedFrom)) && active.length > 1) {
      report('multiple-live-versions', active[0], active.map((entry) => field(entry.id)));
    }
    if (members.some((entry) => field(entry.correctedFrom)) && active.length === 0
      && members.some((entry) => entry.state === 'superseded' || entry.state === 'rolled_back')
      && !members.some((entry) => entry.state === 'archived' || entry.state === 'rejected' || entry.state === 'pending')) {
      report('version-chain-without-live-head', members.find((entry) => field(entry.id) === root) ?? members[0], members.map((entry) => field(entry.id)));
    }
  }
  return {
    kind: 'read-only-correction-diagnostics', version: 1, readOnly: true, restorable: false,
    note: 'Suspicious metadata only; findings do not prove corruption. Review a backup and version history before any separately authorized repair.',
    entries: entries.length, findings,
    summary: findings.reduce((counts, finding) => ({ ...counts, [finding.code]: (counts[finding.code] ?? 0) + 1 }), {}),
  };
}

export function inspectCorrections(entriesFile) {
  if (typeof entriesFile !== 'string' || !entriesFile.trim()) throw Error('An explicit entries JSONL path is required');
  const file = resolve(entriesFile);
  const before = statSync(file);
  if (!before.isFile()) throw Error('Entries path must be a regular JSONL file');
  const bytes = readFileSync(file);
  const after = statSync(file);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino) {
    throw Error('Entries changed during inspection; retry against a stable backup');
  }
  const entries = [];
  const parseErrors = [];
  for (const [index, raw] of bytes.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    try {
      const entry = JSON.parse(raw);
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw Error('Entry must be an object');
      entries.push({ ...entry, line: index + 1 });
    } catch {
      parseErrors.push({ line: index + 1, reason: 'invalid-jsonl-entry' });
    }
  }
  return {
    ...diagnoseCorrections(entries), file,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    consistency: 'Best-effort file stat checks; this is not a transactional snapshot.', parseErrors,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--entries' || !args[1] || args[1].startsWith('--')) {
    console.error('Usage: node tools/detect-invalid-corrections.mjs --entries PATH_TO_ENTRIES_JSONL\nRead-only: prints JSON to stdout; never restores, modifies, or creates files.');
    process.exitCode = 2;
  } else {
    try {
      const report = inspectCorrections(args[1]);
      console.log(JSON.stringify(report, null, 2));
      if (report.parseErrors.length) process.exitCode = 2;
    } catch (error) {
      console.error(`Correction inspection failed: ${error.message}`);
      process.exitCode = 2;
    }
  }
}
