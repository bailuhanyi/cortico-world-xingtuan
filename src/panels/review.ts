import { dirname } from 'node:path';
import { loadEntries, withEntryWriteLock, loadDuplicateMergeSnapshots, saveDuplicateMergeSnapshots, type EntryState } from '../memory/store.ts';
import { previewDuplicateClusters, applyDuplicateClusterMerge, undoDuplicateClusterMerge, type DuplicateMergeOptions } from '../memory/consolidate.ts';
import { cleanAsks, recordAliases } from '../memory/aliases.ts';
import type { PanelTable, ReviewPanelContext } from './types.ts';

export function createReviewHandlers(ctx: ReviewPanelContext): PanelTable {
  const reviewQueue = (args: unknown[]) => {
    const arg = (args[0] ?? {}) as { state?: string; limit?: number; offset?: number; q?: string; region?: string; chat?: string; speaker?: string };
    return ctx.reviewQueue(arg);
  };
  return {
    dedupPreview: (args) => {
      const arg = (args[0] ?? {}) as { limit?: number; threshold?: number };
      const entries = loadEntries(ctx.entriesFile());
      return { ok: true, version: entries.length, ...previewDuplicateClusters(entries, { limit: arg.limit, threshold: arg.threshold }) };
    },
    dedupMerge: (args) => {
      const arg = (args[0] ?? {}) as DuplicateMergeOptions & { version?: number };
      return withEntryWriteLock(ctx.entriesFile(), () => {
        const entries = loadEntries(ctx.entriesFile());
        if (arg.version !== undefined && arg.version !== entries.length) {
          return { ok: false, conflict: true, message: '记忆库已发生变化，请刷新预览后重试' };
        }
        const memoryDir = dirname(ctx.entriesFile());
        const snapshots = loadDuplicateMergeSnapshots(memoryDir);
        const result = applyDuplicateClusterMerge(entries, { clusterIds: arg.clusterIds, limit: arg.limit, threshold: arg.threshold });
        if (result.mergedEntries) {
          saveDuplicateMergeSnapshots(memoryDir, [...snapshots, result.snapshot]);
          try {
            ctx.saveAll(entries);
          } catch (error) {
            saveDuplicateMergeSnapshots(memoryDir, snapshots);
            throw error;
          }
          ctx.governance()?.logOp('dedup_merge', result.batchId, 0, JSON.stringify({ mergedClusters: result.mergedClusters, mergedEntries: result.mergedEntries }));
        }
        return { ok: true, batchId: result.batchId, mergedClusters: result.mergedClusters, mergedEntries: result.mergedEntries, version: entries.length };
      });
    },
    dedupUndo: (args) => {
      const arg = (args[0] ?? {}) as { batchId?: string };
      return withEntryWriteLock(ctx.entriesFile(), () => {
        const memoryDir = dirname(ctx.entriesFile());
        const snapshots = loadDuplicateMergeSnapshots(memoryDir);
        const snapshot = arg.batchId === undefined ? snapshots.findLast((item) => !item.undone)
          : snapshots.find((item) => item.batchId === arg.batchId);
        if (!snapshot) return { ok: false, message: '没有可撤销的合并记录' };
        if (snapshot.undone) return { ok: true, batchId: snapshot.batchId, restored: 0 };
        const entries = loadEntries(ctx.entriesFile());
        const result = undoDuplicateClusterMerge(entries, snapshot);
        ctx.saveAll(entries);
        snapshot.undoneAt = new Date().toISOString();
        saveDuplicateMergeSnapshots(memoryDir, snapshots);
        ctx.governance()?.logOp('dedup_undo', snapshot.batchId, 0, JSON.stringify({ restored: result.restored }));
        return { ok: true, batchId: snapshot.batchId, restored: result.restored };
      });
    },
    unsupersede: (args) => {
      const arg = (args[0] ?? {}) as { id?: string; reason?: string };
      const result = ctx.unsupersedeEntry(String(arg.id ?? '').trim(), String(arg.reason ?? '').trim());
      if (!result.ok) throw new Error(result.message);
      return result;
    },
    review: (args) => {
      const arg = (args[0] ?? {}) as { id?: string; state?: string; reason?: string };
      const state = String(arg.state ?? '').trim() as EntryState;
      if (!['active', 'pending', 'rejected', 'archived'].includes(state)) throw new Error(`不认识的状态：${state}`);
      const r = ctx.reviewEntry(String(arg.id ?? ''), state, String(arg.reason ?? ''));
      if (!r.ok) throw new Error(r.message);
      return r;
    },
    reviewBatch: (args) => {
      const arg = (args[0] ?? {}) as { ids?: unknown; state?: string; reason?: string };
      const state = String(arg.state ?? '').trim() as EntryState;
      if (!['active', 'rejected', 'archived'].includes(state)) throw new Error(`不认识的状态：${state}`);
      return ctx.reviewBatch(Array.isArray(arg.ids) ? arg.ids.map(String) : [], state, String(arg.reason ?? ''));
    },
    validity: (args) => {
      const arg = (args[0] ?? {}) as Record<string, unknown>;
      const r = ctx.setEntryValidity(String(arg.id ?? ''), arg, String(arg.reason ?? ''));
      if (!r.ok) throw new Error(r.message);
      return r;
    },
    alias: (args) => {
      const arg = (args[0] ?? {}) as { id?: string; asks?: unknown };
      const id = String(arg.id ?? '').trim(); const asks = cleanAsks(arg.asks);
      if (!id || !asks.length) throw new Error('alias 需要 id 和 1~3 个 asks');
      const dir = String(ctx.getConfig().memory?.dir ?? '').trim();
      if (!dir || !ctx.memoryEntries().some((e) => String(e.id) === id)) throw new Error(`库里没有 ${id}`);
      const rec = recordAliases(dir, id, asks, '面板'); ctx.clearAliasCache();
      return { ok: rec.saved.length > 0, saved: rec.saved, skipped: rec.skipped, message: rec.saved.length ? `已保存 ${rec.saved.length} 个问法别名` : '没有保存别名' };
    },
    pin: (args) => {
      const arg = (args[0] ?? {}) as { id?: string; pinned?: boolean; reason?: string };
      const r = ctx.setEntryPin(String(arg.id ?? ''), arg.pinned === true, String(arg.reason ?? ''));
      if (!r.ok) throw new Error(r.message);
      return r;
    },
    correct: (args) => {
      const arg = (args[0] ?? {}) as { id?: string; text?: string; weight?: number | null; reason?: string };
      const r = ctx.correctEntry(String(arg.id ?? ''), String(arg.text ?? ''), arg.weight === undefined ? null : Number(arg.weight), String(arg.reason ?? ''));
      if (!r.ok) throw new Error(r.message);
      return r;
    },
    rollback: (args) => {
      const arg = (args[0] ?? {}) as { id?: string; reason?: string };
      const r = ctx.rollbackEntry(String(arg.id ?? ''), String(arg.reason ?? ''));
      if (!r.ok) throw new Error(r.message);
      return r;
    },
    export: (args) => {
      const arg = (args[0] ?? {}) as { format?: string; approvedOnly?: boolean };
      return ctx.exportMemory(String(arg.format ?? 'sqlite') === 'md' ? 'md' : 'sqlite', arg.approvedOnly !== false);
    },
    ops: (args) => {
      const rows = ctx.governance()?.ops(undefined, Number((args[0] as { limit?: number } | undefined)?.limit) || 30) ?? [];
      const previews = new Map(ctx.memoryEntries().map((entry) => [String(entry.id), Array.from(String(entry.text ?? '')).slice(0, 48).join('')]));
      return rows.map((row) => ({ ...row, textPreview: previews.get(String(row.entryId)) ?? '' }));
    },
    queue: reviewQueue,
    reviewQueue,
    import: (args) => {
      const arg = (args[0] ?? {}) as { path?: string; preview?: boolean };
      return ctx.importMemory(String(arg.path ?? ''), { preview: arg.preview === true });
    },
    approveAll: (args) => {
      const arg = (args[0] ?? {}) as { reason?: string };
      return ctx.approveAllPending(String(arg.reason ?? '') || '批量通过');
    },
    batches: (args) => {
      return ctx.importBatches();
    },
    undoImport: (args) => {
      const arg = (args[0] ?? {}) as { batch?: string; reason?: string };
      return ctx.undoImportBatch(String(arg.batch ?? ''), String(arg.reason ?? '') || '撤销导入批次');
    },
  };
}
