import { describeEntry, buildNav, queryEntries, type EntryQuery } from '../memory/nav.ts';
import { loadAliases } from '../memory/aliases.ts';
import { retrievalWeightOf } from '../memory/search.ts';
import type { NavPanelContext, PanelTable } from './types.ts';

export function createNavHandlers(ctx: NavPanelContext): PanelTable {
  return {
    nav: (args) => {
      const arg = (args[0] ?? {}) as { state?: string };
      return buildNav(ctx.memoryEntries(), { ownerId: ctx.getOwnerId(), state: String(arg.state ?? '') });
    },
    entries: (args) => {
      const query = (args[0] ?? {}) as EntryQuery;
      return queryEntries(ctx.memoryEntries(), query, { now: Date.now(), ownerId: ctx.getOwnerId() });
    },
    sourceWindow: (args) => ctx.sourceWindow((args[0] ?? {}) as { id?: unknown; offset?: unknown; limit?: unknown }),
    entry: (args) => {
      const arg = args[0] as unknown;
      const id = String(typeof arg === 'string' ? arg : (arg as { id?: unknown } | null)?.id ?? '').trim();
      const entry = ctx.memoryEntries().find((item) => String(item.id) === id);
      if (!entry) throw new Error(`没有这条记忆：${id || '(空)'}（可能已被合并，去“状态 → 已合并”里找）`);
      const ownerId = ctx.getOwnerId();
      const now = Date.now();
      const detail = describeEntry(entry, { now, ownerId, retrievalWeight: retrievalWeightOf(entry, now, ownerId) });
      const allEntries = ctx.memoryEntries();
      const nodes: string[] = [];
      const digits = /(\d{5,})/.exec(String(entry.src?.chat || ''))?.[1] || '';
      if (digits) nodes.push('chat:' + digits);
      const who = String(entry.src?.speakerId || entry.src?.speaker || '').trim();
      if (who) nodes.push('person:' + who);
      const edges = { temporal: 0, co: 0, tag: 0, ground: 0 } as Record<string, number>;
      try {
        for (const edge of ctx.edgeList()) {
          if (edge.a !== id && edge.b !== id) continue;
          if (edge.type in edges) edges[edge.type] += 1;
        }
      } catch {}
      return {
        ...detail,
        source: ctx.archiveSnippet(entry),
        nodes,
        edges,
        siblings: ctx.entrySiblings(entry, allEntries),
        supersedeChain: ctx.entrySupersedeChain(entry, allEntries),
        state: String(entry.state ?? 'active'),
        rev: Number(entry.rev) || 1,
        pin: Boolean(entry.pin),
        validity: entry.validity ?? null,
        aliases: loadAliases(ctx.getMemoryDir()).get(String(entry.id)) ?? [],
        history: ctx.governance()?.versions(ctx.chainRoot(entry)) ?? [],
        canRollback: ctx.rollbackTarget(entry) !== null,
        ops: ctx.governance()?.ops(String(entry.id), 20) ?? [],
      };
    },
  };
}
