import { createHash } from 'node:crypto';
import type { Entry } from './store.ts';
import { isActiveEntry } from './store.ts';

export function isDerived(entry: Entry): boolean {
  return Boolean(entry.derivation) || entry.tags?.some((tag) => tag === '周反思' || tag === '日记')
    || entry.batch === 'journal' || String(entry.batch ?? '').startsWith('reflect-')
    || /^(反思[\\/])|(?:^|[\\/])journal\.jsonl$/.test(String(entry.src?.file ?? ''));
}
export function primaryMaterials(entries: Entry[]): Entry[] {
  return entries.filter((e) => isActiveEntry(e) && !isDerived(e) && Boolean(e.src?.file) && Number(e.src?.line) > 0);
}
/** 引用快照只证明当时选了哪些材料，不自动证明反思的结论。 */
export function materialRefs(entries: Entry[]) {
  return entries.map((e) => ({ entryId: e.id, rev: e.rev ?? 1, textHash: createHash('sha256').update(e.text).digest('hex'),
    file: e.src.file, line: e.src.line, chat: e.src.chat, ...(e.src.msgId ? { msgId: e.src.msgId } : {}) }));
}
export function derivationFor(kind: 'reflection' | 'journal', entries: Entry[], createdAt: string) {
  return { kind, depth: 1, createdAt, sourceRefs: materialRefs(entries),
    basis: entries.length ? 'selected-primary-materials' : 'unlinked-self-report', verified: false } as const;
}

export type DerivationStatus = { usable: boolean; reason: 'not-derived' | 'ok' | 'missing-source' | 'ambiguous-source' | 'source-state' | 'revision-changed' | 'text-changed' | 'scope-changed' };

/**
 * 派生条目只在它引用的每个源仍是同一版本、同一正文、同一出处时参与普通召回。
 * 这里读全量数组而不改状态，因此历史自述仍可审计，且 duplicate id 会保守地失效。
 */
export function derivationStatus(entry: Entry, entries: Entry[], byId?: Map<string, Entry[]>): DerivationStatus {
  if (!isDerived(entry) || !entry.derivation) return { usable: true, reason: 'not-derived' };
  const ids = byId ?? entries.reduce((map, candidate) => {
    const key = String(candidate.id);
    map.set(key, [...(map.get(key) ?? []), candidate]);
    return map;
  }, new Map<string, Entry[]>());
  for (const ref of entry.derivation.sourceRefs ?? []) {
    const matches = ids.get(String(ref.entryId)) ?? [];
    if (matches.length === 0) return { usable: false, reason: 'missing-source' };
    if (matches.length !== 1) return { usable: false, reason: 'ambiguous-source' };
    const source = matches[0];
    if (!isActiveEntry(source) || isDerived(source)) return { usable: false, reason: 'source-state' };
    if ((source.rev ?? 1) !== (ref.rev ?? 1)) return { usable: false, reason: 'revision-changed' };
    if (createHash('sha256').update(String(source.text ?? '')).digest('hex') !== String(ref.textHash ?? '')) {
      return { usable: false, reason: 'text-changed' };
    }
    if (String(source.src?.file ?? '') !== String(ref.file ?? '')
      || Number(source.src?.line ?? 0) !== Number(ref.line ?? 0)
      || String(source.src?.chat ?? '') !== String(ref.chat ?? '')
      || String(source.src?.msgId ?? '') !== String(ref.msgId ?? '')) {
      return { usable: false, reason: 'scope-changed' };
    }
  }
  return { usable: true, reason: 'ok' };
}

export function recallableEntries(entries: Entry[]): Entry[] {
  const byId = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = String(entry.id);
    const matches = byId.get(key) ?? [];
    matches.push(entry);
    byId.set(key, matches);
  }
  return entries.filter((entry) => !isDerived(entry) || derivationStatus(entry, entries, byId).usable);
}
