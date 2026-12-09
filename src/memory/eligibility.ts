/** One eligibility boundary shared by lexical, alias, semantic and resident reads. */
import type { Entry } from './store.ts';
import { isActiveEntry } from './store.ts';
import { derivationStatus } from './derived.ts';
import { isTemporallyVisible, type TemporalQuery } from './temporal.ts';
import { entryReadable } from './source.ts';

export type RecallScope = { chat: string; ownerId: string; aliases?: Map<string, string> };
export function selectRecallEntries(entries: Entry[], options: { temporal?: TemporalQuery; scope?: RecallScope } = {}) {
  const byId = new Map<string, Entry[]>();
  for (const entry of entries) {
    const list = byId.get(String(entry.id)) ?? [];
    list.push(entry); byId.set(String(entry.id), list);
  }
  const accepted: Entry[] = [];
  const excluded: Array<{ entry: Entry; reason: string }> = [];
  for (const entry of entries) {
    let reason = '';
    if ((byId.get(String(entry.id))?.length ?? 0) !== 1) reason = 'ambiguous-id';
    else if (!isActiveEntry(entry)) reason = 'inactive-state';
    else if (options.scope && !entryReadable(entry, options.scope.chat, options.scope.ownerId, options.scope.aliases)) reason = 'scope';
    else if (!isTemporallyVisible(entry, options.temporal)) reason = 'temporal';
    else {
      const dependency = derivationStatus(entry, entries, byId);
      if (!dependency.usable) reason = `derived:${dependency.reason}`;
      else if (options.scope && entry.derivation?.sourceRefs.some((ref) => {
        const source = byId.get(ref.entryId)?.[0];
        return !source || !entryReadable(source, options.scope!.chat, options.scope!.ownerId, options.scope!.aliases);
      })) reason = 'dependency-scope';
      else if (entry.derivation?.sourceRefs.some((ref) => {
        const source = byId.get(ref.entryId)?.[0];
        return !source || !isTemporallyVisible(source, options.temporal);
      })) reason = 'dependency-temporal';
    }
    if (reason) excluded.push({ entry, reason }); else accepted.push(entry);
  }
  return { entries: accepted, excluded };
}
