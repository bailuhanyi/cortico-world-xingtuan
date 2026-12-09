/**
 * consolidate.ts —— 夜间巩固与维护（08 v1.1 §7）
 *
 * 六个算子 + 两个新算子（晋升、容量下沉），全部**只改字段、不删行**：
 *   合并（相似 ≥0.78）：新条打 dupOf/invalid，旧条保留
 *   抽象（≤3/夜）：本版**不实现**（要模型），留接口位
 *   时间连线：同会话 2 小时窗口建 temporal 边（返回边表，由调用方落盘）
 *   冲突取代：同话题且明显矛盾 → 新条 invalid=false、旧条 invalid=true（本版只做精确重复）
 *   自审（≤3 条/夜删除）→ 改成降级：level→normal、weight×0.5、hidden=true
 *   情绪回归：valence 每晚 ×0.98
 *   晋升：hits ≥4 → important；≥12 → core，weight×1.2（最多叠 3 次）
 *   容量下沉：热库 >5000 节点 → 按 weight 排序，尾部 hot=false
 *
 * 纯 ESM TypeScript、零依赖。
 */
import { canMergeEntries, entryDedupScope, isActiveEntry, normalizeLevel } from './store.ts';
import { createHash } from 'node:crypto';
import type { Entry, DuplicateMergeSnapshot } from './types.ts';
import { jaccard, shouldMerge } from './gua.ts';
import { sourceChatKey } from './source.ts';
import { applyImportance } from './imp.ts';
import { weightVersionOf, WEIGHT_VERSION } from './ladder.ts';
import { decayOf } from './decay.ts';
import type { Edge } from './graph.ts';

export type { DuplicateMergeSnapshot } from './types.ts';

export type ConsolidateStats = {
  scored: number;
  changed: number;
  merged: number;
  superseded?: number;
  promoted: number;
  demoted: number;
  timeEdges: number;
  valenceDecayed: number;
  sunk: number;
  /** 沉底（archived）了几条 —— 跟 `sunk` 不是一回事：`sunk` 是容量下沉（hot=false）。 */
  sunkToArchive?: number;
  /** 本夜已达升档线但因迟滞没升（下一夜才升）—— imp 口径独有 */
  impPendingUp: number;
  tookMs: number;
};

export type ConsolidateOpts = {
  hotNodes?: number;
  maxSelfReview?: number;
  /** true（默认）= 用 imp.ts 五因子 + 两夜迟滞判定升降档；false = 老 hits 阈值口径 */
  useImp?: boolean;
  /** 主人 QQ（imp 的 src 因子） */
  ownerIds?: string[];
  /** 她自己 QQ（imp 的 src 因子） */
  selfIds?: string[];
  /** true = 只算 imp 不动 level（观察期） */
  impShadow?: boolean;
  /** 沉底（v0.8.22）：又老、又没被想起、又模糊 → archived。默认不开。 */
  sink?: { enabled?: boolean; below?: number; minAgeDays?: number; requireNeverRecalled?: boolean };
};

const DAY = 24 * 60 * 60 * 1000;
const HOT_NODES = 5000;

export type DuplicatePreviewOptions = { threshold?: number; crossSession?: boolean; limit?: number };
export type DuplicatePreviewItem = Pick<Entry, 'id' | 'text' | 't' | 'hits'> & { level: string };
export type DuplicateCluster = {
  clusterId: string;
  primary: DuplicatePreviewItem & { pin: boolean };
  duplicates: Array<DuplicatePreviewItem & { similarity: number; uniqueDetails: string[] }>;
};

const detailSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function uniqueDetailsOf(primary: string, duplicate: string): string[] {
  const words = [...detailSegmenter.segment(duplicate)].filter((part) => part.isWordLike).map((part) => part.segment);
  const markers = duplicate.match(/\d+(?:[.:/-]\d+)*(?:年|月|日|天|点|时|分|秒|元|%|GB|MB)?|[不没无未别]|今天|昨天|明天|下周|上周|去年|今年|明年|[「《“][^」》”]+[」》”]/g) ?? [];
  return [...new Set([...markers, ...words].filter((word) => !primary.includes(word)))];
}

export function previewDuplicateClusters(entries: readonly Entry[], opts: DuplicatePreviewOptions = {}): {
  totalClusters: number; totalDuplicates: number; clusters: DuplicateCluster[];
} {
  const threshold = Number.isFinite(opts.threshold) ? Math.max(0, Math.min(1, opts.threshold!)) : 0.78;
  const ranked = entries.filter(isActiveEntry).slice().sort((first, second) =>
    Number(Boolean(second.pin || normalizeLevel(second.level) === 'core')) - Number(Boolean(first.pin || normalizeLevel(first.level) === 'core'))
    || second.text.length - first.text.length || (Date.parse(second.t) || 0) - (Date.parse(first.t) || 0)
    || first.id.localeCompare(second.id));
  const assigned = new Set<Entry>();
  const clusters: DuplicateCluster[] = [];
  const itemOf = (entry: Entry): DuplicatePreviewItem => ({ id: entry.id, text: entry.text, t: entry.t, level: normalizeLevel(entry.level), hits: entry.hits });
  for (const primary of ranked) {
    if (assigned.has(primary) || !primary.text.trim()) continue;
    const scope = entryDedupScope(primary);
    const duplicates: DuplicateCluster['duplicates'] = [];
    for (const entry of ranked) {
      if (entry === primary || assigned.has(entry) || !entry.text.trim()) continue;
      if (!opts.crossSession && (!scope || scope !== entryDedupScope(entry))) continue;
      const similarity = jaccard(primary.text, entry.text);
      if (similarity < threshold) continue;
      duplicates.push({ ...itemOf(entry), similarity, uniqueDetails: uniqueDetailsOf(primary.text, entry.text) });
      assigned.add(entry);
    }
    assigned.add(primary);
    if (!duplicates.length) continue;
    const clusterId = createHash('sha256').update(JSON.stringify([primary.id, ...duplicates.map((entry) => entry.id)].sort())).digest('hex').slice(0, 16);
    clusters.push({ clusterId, primary: { ...itemOf(primary), pin: Boolean(primary.pin) }, duplicates });
  }
  const limit = Number.isFinite(opts.limit) ? Math.max(0, Math.floor(opts.limit!)) : clusters.length;
  return { totalClusters: clusters.length, totalDuplicates: clusters.reduce((count, cluster) => count + cluster.duplicates.length, 0), clusters: clusters.slice(0, limit) };
}

type DuplicateBefore = DuplicateMergeSnapshot['entries'][number]['before'];
const duplicateSnapshotFields = ['state', 'supersededBy', 'tags', 'dupCount', 'dupSources', 'text', 'hits', 'weight', 'lastHitAt'] as const satisfies readonly (keyof DuplicateBefore)[];

export type DuplicateMergeOptions = { clusterIds?: string[]; threshold?: number; limit?: number; nowIso?: string };

function duplicateBefore(entry: Entry): DuplicateBefore {
  return structuredClone(Object.fromEntries(duplicateSnapshotFields
    .filter((field) => Object.hasOwn(entry, field)).map((field) => [field, entry[field]]))) as DuplicateBefore;
}

export function applyDuplicateClusterMerge(entries: Entry[], opts: DuplicateMergeOptions = {}): {
  batchId: string; mergedClusters: number; mergedEntries: number; snapshot: DuplicateMergeSnapshot;
} {
  const selected = opts.clusterIds === undefined ? null : new Set(opts.clusterIds);
  const clusters = previewDuplicateClusters(entries, opts).clusters.filter((cluster) => !selected || selected.has(cluster.clusterId));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const affectedIds = new Set(clusters.flatMap((cluster) => [cluster.primary.id, ...cluster.duplicates.map((entry) => entry.id)]));
  const affected = entries.filter((entry) => affectedIds.has(entry.id));
  if (affected.length !== affectedIds.size) throw new Error('重复条目 ID 不唯一，无法安全合并');
  const createdAt = opts.nowIso ?? new Date().toISOString();
  const before = affected.map((entry) => ({ id: entry.id, before: duplicateBefore(entry) }));
  const batchId = `dedup-${createHash('sha256').update(JSON.stringify([createdAt, before])).digest('hex').slice(0, 24)}`;
  const snapshot: DuplicateMergeSnapshot = { batchId, createdAt, entries: before };
  let mergedEntries = 0;
  for (const cluster of clusters) {
    const primary = byId.get(cluster.primary.id)!;
    const tags = new Set(primary.tags ?? []);
    const sources = new Set(primary.dupSources ?? []);
    let untracked = Math.max(0, (primary.dupCount ?? 0) - sources.size);
    for (const item of cluster.duplicates) {
      const duplicate = byId.get(item.id)!;
      for (const tag of duplicate.tags ?? []) tags.add(tag);
      const previousSources = new Set(duplicate.dupSources ?? []);
      untracked += Math.max(0, (duplicate.dupCount ?? 0) - previousSources.size);
      for (const source of previousSources) sources.add(source);
      const reference = `${duplicate.src?.file ?? ''}:${duplicate.src?.line ?? ''}`;
      const chat = sourceChatKey(duplicate.src?.chat ?? '');
      sources.add(chat && duplicate.src?.msgId ? JSON.stringify([chat, duplicate.src.msgId])
        : duplicate.src?.file ? reference.replace(/\\/g, '/') : `entry:${duplicate.id}`);
      if (!primary.text.includes(duplicate.text)) primary.text += `\n补充（${duplicate.id}，${reference}）：${duplicate.text}`;
      duplicate.state = 'superseded';
      duplicate.supersededBy = primary.id;
      mergedEntries++;
    }
    primary.tags = [...tags];
    primary.dupSources = [...sources];
    primary.dupCount = sources.size + untracked;
  }
  return { batchId, mergedClusters: clusters.length, mergedEntries, snapshot };
}

export function undoDuplicateClusterMerge(entries: Entry[], snapshot: DuplicateMergeSnapshot): { restored: number; alreadyUndone?: boolean } {
  if (snapshot.undone) return { restored: 0, alreadyUndone: true };
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const affectedIds = new Set(snapshot.entries.map((entry) => entry.id));
  if (affectedIds.size !== snapshot.entries.length || snapshot.entries.some((entry) => !byId.has(entry.id))
    || entries.filter((entry) => affectedIds.has(entry.id)).length !== affectedIds.size) {
    throw new Error('快照中的条目缺失或 ID 不唯一，无法完整撤销');
  }
  let restored = 0;
  for (const saved of snapshot.entries) {
    const entry = byId.get(saved.id)!;
    if (JSON.stringify(duplicateBefore(entry)) === JSON.stringify(saved.before)) continue;
    for (const field of duplicateSnapshotFields) Reflect.deleteProperty(entry, field);
    Object.assign(entry, structuredClone(saved.before));
    restored++;
  }
  snapshot.undone = true;
  return { restored };
}

type Progress = { phase: string; core: string; entity: string; actions: string };

function progressOf(text: string): Progress | null {
  const normalized = String(text ?? '').toLowerCase()
    .replace(/(?:安装|装)(?:好了|好|完了|完(?!成))/g, '安装完成')
    .replace(/调通了?/g, '调试完成')
    .replace(/(安装|调试|部署|开发|测试)中/g, '正在$1')
    .replace(/(?<!安)装(?=\s*[a-z])/g, '安装');
  if (/[?？,，;；]|(?:如果|假如|可能|也许|希望|据说|未|没|不)/.test(normalized)) return null;
  const markers: Array<[string, RegExp]> = [
    ['planned', /准备|计划|打算|待完成/g],
    ['ongoing', /正在|进行中|尚在|仍在/g],
    ['done', /已完成|完成|成功|已上线|已恢复|已解决/g],
    ['failed', /失败|出错|故障/g],
  ];
  let core = normalized;
  const phases: string[] = [];
  for (const [phase, pattern] of markers) {
    if (pattern.test(normalized)) phases.push(phase);
    core = core.replace(pattern, '');
  }
  if (phases.length !== 1) return null;
  core = core.replace(/昨天|今天|目前|现在|已经|终于|开始|继续|状态|进展|我们|我|了|的/g, '')
    .replace(/[\s\p{P}\p{S}]/gu, '');
  const actions = [...new Set(core.match(/安装|调试|部署|开发|测试/g) ?? [])].sort().join('|');
  const entity = core.replace(/安装|调试|部署|开发|测试/g, '');
  if (entity.length < 2) return null;
  return { phase: phases[0], core: entity + actions, entity, actions };
}

function progressScope(entry: Entry): string {
  const chat = String(entry.src?.chat ?? '').trim();
  if (chat) return `chat:${sourceChatKey(chat) || chat}`;
  return entry.region ? `region:${entry.region}` : '';
}

function protectedProgress(entry: Entry): boolean {
  return Boolean(entry.pin || normalizeLevel(entry.level) === 'core' || entry.region === 'flash'
    || entry.validity || entry.validityHistory?.length || entry.derivation || entry.due
    || entry.correctedFrom || entry.replacedBy);
}

function sameProgressSubject(older: Entry, newer: Entry, first: Progress, second: Progress): boolean {
  const olderId = String(older.src?.speakerId ?? '').trim();
  const newerId = String(newer.src?.speakerId ?? '').trim();
  if (olderId && newerId) return olderId === newerId;
  const olderName = String(older.src?.speaker ?? '').trim();
  const newerName = String(newer.src?.speaker ?? '').trim();
  if (olderName && newerName) return olderName === newerName;
  return first.entity === second.entity;
}

function supersedeProgress(entries: Entry[], progress: Map<Entry, Progress | null>): number {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  const scopes = new Map<string, Array<{ entry: Entry; time: number; progress: Progress }>>();
  for (const entry of entries) {
    const profile = progress.get(entry);
    const time = Date.parse(entry.t);
    const scope = progressScope(entry);
    if (!profile || !scope || !Number.isFinite(time) || counts.get(entry.id) !== 1
      || !isActiveEntry(entry) || entry.supersededBy || protectedProgress(entry)) continue;
    const bucket = scopes.get(scope) ?? [];
    bucket.push({ entry, time, progress: profile });
    scopes.set(scope, bucket);
  }
  let superseded = 0;
  for (const bucket of scopes.values()) {
    bucket.sort((first, second) => first.time - second.time || first.entry.id.localeCompare(second.entry.id));
    for (let olderIndex = 0; olderIndex < bucket.length; olderIndex++) {
      const older = bucket[olderIndex];
      for (let newerIndex = olderIndex + 1; newerIndex < bucket.length; newerIndex++) {
        const newer = bucket[newerIndex];
        if (newer.time <= older.time || older.progress.phase === newer.progress.phase) continue;
        if (older.progress.actions !== newer.progress.actions || older.progress.entity !== newer.progress.entity) continue;
        if (jaccard(older.progress.core, newer.progress.core) < 0.85) continue;
        if (!sameProgressSubject(older.entry, newer.entry, older.progress, newer.progress)) continue;
        older.entry.supersededBy = newer.entry.id;
        older.entry.state = 'superseded';
        older.entry.weight *= 0.25;
        newer.entry.supersedes = [...new Set([
          ...(newer.entry.supersedes ?? []), ...(older.entry.supersedes ?? []), older.entry.id,
        ])].filter((id) => id !== newer.entry.id);
        superseded++;
        break;
      }
    }
  }
  return superseded;
}

/**
 * 跑一轮巩固。会就地修改传入的 entries（调用方随后 saveEntries）。
 * 返回新建的 temporal 边（调用方追加到 edges.jsonl）。
 */
export function consolidate(entries: Entry[], now?: number, opts?: ConsolidateOpts): { edges: Edge[]; stats: ConsolidateStats } {
  const t0 = Date.now();
  const at = now ?? t0;
  const hot = opts?.hotNodes ?? HOT_NODES;
  const maxSelfReview = opts?.maxSelfReview ?? 3;
  const useImp = opts?.useImp !== false;
  const stats: ConsolidateStats = { scored: 0, changed: 0, merged: 0, superseded: 0, promoted: 0, demoted: 0, timeEdges: 0, valenceDecayed: 0, sunk: 0, impPendingUp: 0, tookMs: 0 };

  const progress = new Map(entries.map((entry) => [entry, progressOf(entry.text)]));
  stats.superseded = supersedeProgress(entries, progress);
  stats.changed += stats.superseded * 2;
  const valid = entries.filter(isActiveEntry);

  // ① 合并：同 region 内两两比（按 tag 分桶降低比较量）
  const buckets = new Map<string, Entry[]>();
  for (const e of valid) {
    for (const tag of e.tags || []) {
      if (!buckets.has(tag)) buckets.set(tag, []);
      const arr = buckets.get(tag)!;
      if (arr.length < 80) arr.push(e);
    }
  }
  const mergedIds = new Set<string>();
  for (const arr of buckets.values()) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const a = arr[i], b = arr[j];
        if (mergedIds.has(b.id) || mergedIds.has(a.id)) continue;
        if (a.pin || b.pin || normalizeLevel(a.level) === 'core' || normalizeLevel(b.level) === 'core') continue;
        if (a.supersededBy || b.supersededBy || a.supersedes?.length || b.supersedes?.length) continue;
        const firstProgress = progress.get(a), secondProgress = progress.get(b);
        if (firstProgress && secondProgress && firstProgress.phase !== secondProgress.phase) continue;
        if (!canMergeEntries(a, b)) continue;
        if (!shouldMerge(a, b)) continue;
        // 保留 weight 高的，另一条打 dupOf
        const [keep, drop] = a.weight >= b.weight ? [a, b] : [b, a];
        drop.dupOf = keep.id;
        drop.invalid = true;
        keep.hits = (keep.hits || 0) + 1;
        mergedIds.add(drop.id);
        stats.merged++;
        stats.changed++;
      }
    }
  }

  // ② 时间连线：同会话、2 小时内、相邻两条
  const byChat = new Map<string, Entry[]>();
  for (const e of valid) {
    if (!isActiveEntry(e)) continue;
    const chat = e.src?.chat || 'unknown';
    if (!byChat.has(chat)) byChat.set(chat, []);
    byChat.get(chat)!.push(e);
  }
  const edges: Edge[] = [];
  for (const arr of byChat.values()) {
    arr.sort((a, b) => (Date.parse(a.t) || 0) - (Date.parse(b.t) || 0));
    for (let i = 1; i < arr.length; i++) {
      const dt = Math.abs((Date.parse(arr[i].t) || 0) - (Date.parse(arr[i - 1].t) || 0));
      if (dt <= 2 * 60 * 60 * 1000) {
        edges.push({ a: arr[i - 1].id, b: arr[i].id, type: 'temporal' });
        stats.timeEdges++;
      }
    }
  }

  // ③ 重要度 → 等级：默认走 imp.ts 的五因子 + 两夜迟滞（2026-10-30 从 1.0 搬）。
  //    老口径（hits≥4→important、≥12→core）保留在 useImp=false 时，用作回滚。
  //    为什么换：召回只碰 ~5% 的库，「被召回 4 次」≈「碰巧落在能匹配的会话里」，不是重要度。
  if (useImp) {
    const s = applyImportance(valid.filter(isActiveEntry), {
      now: at,
      ownerIds: opts?.ownerIds ?? [],
      selfIds: opts?.selfIds ?? [],
      shadow: opts?.impShadow === true,
    });
    stats.promoted += s.promoted;
    stats.demoted += s.demoted;
    stats.impPendingUp += s.pendingUp;
    stats.scored += s.scored;
    stats.changed += s.scored;
  } else {
    for (const e of valid) {
      if (!isActiveEntry(e)) continue;
      const hits = e.hits || 0;
      const lv = normalizeLevel(e.level);
      // C 批（2026-11-06）：wv=2 的新条目不再把晋升倍数烤进 weight（ladder 现算）。
      const baked = weightVersionOf(e) < WEIGHT_VERSION;
      if (hits >= 12 && lv !== 'core') {
        e.level = 'core';
        if (baked) e.weight = Math.min(Number(e.weight || 1) * 1.2, 99);
        stats.promoted++;
        stats.changed++;
      } else if (hits >= 4 && lv === 'normal') {
        e.level = 'important';
        if (baked) e.weight = Math.min(Number(e.weight || 1) * 1.2, 99);
        stats.promoted++;
        stats.changed++;
      }
    }
  }

  // 情绪回归：两种口径都要跑
  for (const e of valid) {
    if (!isActiveEntry(e)) continue;
    if (typeof e.valence === 'number' && e.valence !== 0) {
      e.valence = e.valence * 0.98;
      stats.valenceDecayed++;
      stats.changed++;
    }
  }

  // ④ 自审 → 降级（最多 3 条/夜）：最低权重、从未命中、且不是主人/flash 的
  // 主人判据用「说话人身份」src.speakerId（昵称比不出主人）；认不出身份的照旧可能被降级。
  const candidates = valid
    .filter(isActiveEntry)
    .filter((e) => (e.hits || 0) === 0 && e.region !== 'flash' && normalizeLevel(e.level) === 'normal')
    .filter((e) => !(e.ownerId && e.src?.speakerId && String(e.src.speakerId) === String(e.ownerId)))
    .sort((a, b) => (a.weight || 0) - (b.weight || 0))
    .slice(0, maxSelfReview);
  for (const e of candidates) {
    // wv=2 的条目靠 `hidden` 就已经退出检索了，再乘一次 0.5 会和 ladder 的
    // 自降倍率重复计（而且它的 weight 应该是原子的 w0，不该被夜里的维护改）。
    if (weightVersionOf(e) < WEIGHT_VERSION) e.weight = Math.max(0.1, Number(e.weight || 1) * 0.5);
    e.hidden = true;
    stats.demoted++;
    stats.changed++;
  }

  // ⑤ 容量下沉：热库超限 → 尾部 hot=false（不删、可查历史）
  const active = valid.filter(isActiveEntry);
  const hotEntries = new Set([...active].sort((first, second) => (second.weight || 0) - (first.weight || 0)).slice(0, hot));
  for (const entry of active) {
    const nextHot = hotEntries.has(entry);
    if (entry.hot !== nextHot) {
      entry.hot = nextHot;
      stats.changed++;
      if (!nextHot) stats.sunk++;
    }
  }

  // ⑥ 沉底（v0.8.22，2026-11-06）：又老、又没被想起过、又已经模糊 → `state='archived'`。
  //
  // 为什么需要：`decayOf` 自带 0.12 复习底，所以「衰减」永远到不了 0 —— 一条记忆
  // 31.5 天之后会永远停在「只剩个大概」。库越大，这种半死不活的条目越多，
  // 常驻块里「只剩个大概」的比例也越高。它（memory-weight）在 122 天把卡搬进墓地，
  // 我们这边对应物就是 `archived` —— 现成的：不删行、不进检索、面板可见、
  // `xingtuan_review action=approve` 捞得回来。
  //
  // 三条闸一个都不能少：老（minAgeDays）+ 没被想起过（recallCount=0）+ 真的模糊（below）。
  // 默认**关**（`memory.consolidate.sink.enabled`），先看着再说 —— 埋她的旧事是不可逆的观感损失。
  const sinkCfg = opts?.sink;
  if (sinkCfg?.enabled === true) {
    const below = Math.max(0, Number(sinkCfg.below ?? 0.15));
    const minAgeDays = Math.max(1, Number(sinkCfg.minAgeDays ?? 133));
    for (const e of valid) {
      if (e.invalid || e.pin) continue;
      if (sinkCfg.requireNeverRecalled !== false && Number(e.recallCount || 0) > 0) continue;
      const ageDays = (at - (Date.parse(String(e.t)) || at)) / DAY;
      if (ageDays < minAgeDays) continue;
      if (decayOf(e, at) >= below) continue;
      e.state = 'archived';
      stats.sunkToArchive = (stats.sunkToArchive ?? 0) + 1;
      stats.changed++;
    }
  }

  stats.tookMs = Date.now() - t0;
  return { edges, stats };
}
