/**
 * store.ts —— 命题层落盘（workspace/memory/entries.jsonl）
 *
 * 设计要点（对齐 08-记忆管理系统设计_v1.1 §3）：
 * - entries.jsonl 一行一条命题，带 src{file,line,speaker,chat} 证据链；元数据更新原子重写。
 * - 写入重复观察执行 NOOP，保留旧正文与召回计数，只更新 dupCount / dupSources。
 * - 写入时就地算 gua（六爻编码）与初值 weight（惊讶度 w0 = w_base × (1+s)）。
 * - level 统一成字符串 'normal' | 'important' | 'core'（历史数据可能是数字 1/3/10，读取时归一化）。
 *
 * 纯 ESM TypeScript、零依赖，Node 24 类型剥离直接可跑。
 */
import { readFileSync, appendFileSync, writeFileSync, existsSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import type { EntryLevel, EntryState, FactValidity, Entry, DuplicateMergeSnapshot } from './types.ts';
import { createHash } from 'node:crypto';
import { computeGua, jaccard } from './gua.ts';
import { scrubText } from './sanitize.ts';
import { sourceChatKey } from './source.ts';

export type { EntryLevel, EntryState, FactValidity, Entry } from './types.ts';

/** 这条记忆参不参与检索：状态 + 老的 invalid/hidden 都算数。 */
export function isActiveEntry(e: Entry | null | undefined): boolean {
  if (!e || e.invalid || e.hidden) return false;
  return e.state === undefined || e.state === 'active';
}

export function isExpired(entry: Pick<Entry, 'validity'>, nowMs = Date.now()): boolean {
  return Boolean(entry.validity?.validTo && Date.parse(entry.validity.validTo) <= nowMs);
}

export function isUnverifiedOld(entry: Entry, nowMs = Date.now(), days = 90): boolean {
  if (!isActiveEntry(entry) || entry.validity?.validTo || entry.pin || normalizeLevel(entry.level) === 'core') return false;
  const anchor = Date.parse(entry.lastVerifiedAt || entry.lastHitAt || entry.t);
  return Number.isFinite(anchor) && nowMs - anchor > days * 86400000;
}

/** 数字 level 归一化：10→core、3→important、其它→normal（W_LEVEL 口径）。 */
export function normalizeLevel(level: EntryLevel | number | undefined): EntryLevel {
  if (level === 'core' || level === 'important' || level === 'normal') return level;
  const n = Number(level ?? 1);
  if (n >= 10) return 'core';
  if (n >= 3) return 'important';
  return 'normal';
}

/** 权重基数：主人 4.0 / 其他人 1.5（08 §4）。 */
export function baseWeight(ownerId: string | undefined, speakerId: string | undefined): number {
  return ownerId && speakerId && String(ownerId) === String(speakerId) ? 4.0 : 1.5;
}

/** 惊讶度：1 - 与已有记忆的最大 Jaccard（取最近 200 条比较，避免 O(n²) 拖慢写入）。 */
const SURPRISE_REF = 200;

function surpriseOf(text: string, recent: Entry[]): number {
  let max = 0;
  for (let i = recent.length - 1, seen = 0; i >= 0 && seen < SURPRISE_REF; i--) {
    const x = recent[i];
    if (!x || x.invalid || x.hidden) continue;
    seen += 1;
    const sim = jaccard(text, String(x.text ?? ''));
    if (sim > max) {
      max = sim;
      if (max >= 1) break;
    }
  }
  return 1 - max;
}
export function loadEntries(file: string): Entry[] {
  if (!existsSync(file)) return [];
  const out: Entry[] = [];
  const raw = readFileSync(file, 'utf8');
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const e = JSON.parse(s) as Entry;
      e.level = normalizeLevel(e.level);
      out.push(e);
    } catch {
      // 坏行跳过，不影响整库（日志由调用方决定是否记）
    }
  }
  return out;
}

function ensureDir(file: string): void {
  const d = dirname(file);
  if (d && !existsSync(d)) mkdirSync(d, { recursive: true });
}

/**
 * 重叠系数 `|A∩B| / min(|A|,|B|)`（D1，2026-11-06；思路借 memory-weight 的 `overlap()`）。
 *
 * 为什么入库去重要多这一道：Jaccard 会被长度稀释 —— 「总结图那事呢」跟一条 60 字的
 * 长记忆比，Jaccard 只有 0.1，判成不相关，于是同一件事被记两遍。重叠系数只问
 * 「短的那边有多少被覆盖」，这才是「她又在说同一件事」的正确语义。
 *
 * 它只作**补充**判据：极性必须一致、且新条更短（长条吞短条才用得上），门槛 0.85 也很严
 * —— 宁可漏一次，也不能把两句不同的事合成一条（合并是打 invalid，几乎不可逆）。
 */
export function overlapOf(a: string, b: string): number {
  const A = bigramsOf(a);
  const B = bigramsOf(b);
  if (!A.size || !B.size) return 0;
  const [small, large] = A.size <= B.size ? [A, B] : [B, A];
  let inter = 0;
  for (const g of small) if (large.has(g)) inter += 1;
  return inter / small.size;
}

/** 字符 bigram 集合（去标点空白，与 gua/gate 同口径）。 */
function bigramsOf(text: unknown): Set<string> {
  const s = String(text ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const out = new Set<string>();
  for (let i = 0; i + 1 < s.length; i += 1) out.add(s.slice(i, i + 2));
  if (s.length === 1) out.add(s);
  return out;
}

function conflictDetails(text: string): string[] {
  return (text.toLowerCase().match(/\d+(?:[.:/-]\d+)*|[零〇一二两三四五六七八九十百千万亿]+|[a-z]+/g) ?? []).sort();
}

export function isWriteDuplicate(candidate: Entry, stored: Entry): boolean {
  if (!canMergeEntries(candidate, stored) || candidate.region === 'flash' || stored.region === 'flash') return false;
  if (!candidate.text.trim() || !stored.text.trim()) return false;
  if (candidate.valence * stored.valence < 0) return false;
  if (candidate.region !== stored.region && !candidate.tags?.some((tag) => stored.tags?.includes(tag))) return false;
  const candidateDetails = conflictDetails(candidate.text);
  const storedDetails = conflictDetails(stored.text);
  const negations = (text: string) => (text.match(/[不没无未别]|\b(?:not|no|never|without)\b/gi) ?? []).sort().join('|');
  if (jaccard(candidate.text, stored.text) >= 0.78 && negations(candidate.text) === negations(stored.text)
    && candidateDetails.join('|') === storedDetails.join('|')) return true;
  const clauses = stored.text.split(/[，,。；;]|(?=让|请|记得)/).filter(Boolean);
  return candidate.text.length <= stored.text.length && candidateDetails.every((detail) => storedDetails.includes(detail))
    && clauses.some((clause) => negations(candidate.text) === negations(clause) && overlapOf(candidate.text, clause) >= 0.85);
}

function observationKey(entry: Entry): string {
  return originalEventKey(entry) ?? (entry.src?.file && Number.isFinite(entry.src.line)
    ? `${entry.src.file.replace(/\\/g, '/')}:${entry.src.line}`
    : JSON.stringify([entryDedupScope(entry), entry.id, entryContentKey(entry)]));
}

function observeDuplicate(stored: Entry, candidate: Entry): boolean {
  if (!isActiveEntry(stored) || !isActiveEntry(candidate)) return false;
  const scope = entryDedupScope(candidate);
  if (!scope || scope !== entryDedupScope(stored)) return false;
  const key = observationKey(candidate);
  if (key === observationKey(stored) || stored.dupSources?.includes(key)) return false;
  stored.dupSources = [...(stored.dupSources ?? []), key];
  stored.dupCount = Math.max(Number(stored.dupCount) || 0, stored.dupSources.length - 1) + 1;
  return true;
}

/**
 * 内容指纹：`时间 + 文本` 的 sha1 前 10 位。
 *
 * 为什么需要：id 以前用行号（`e_日期_会话_行号`），md 一旦被重写/插行，同一句话就换新 id，
 * 靠 id 去重兜不住 → 重复入库（作者库里那 829 个重复 id 就是这么来的）。
 * 现在 id 和入库去重都看内容指纹：同一句、同一秒、同一会话，永远只有一条。
 */
export function contentKeyOf(t: string, text: string): string {
  return createHash('sha1').update(`${String(t ?? '')}\u0000${String(text ?? '')}`).digest('hex').slice(0, 10);
}

export function entryContentKey(e: Entry): string {
  return contentKeyOf(String(e?.t ?? ''), String(e?.text ?? ''));
}

function entryChatScope(entry: Entry): string {
  const rawChat = String(entry.src?.chat ?? '').trim();
  const file = String(entry.src?.file ?? '').trim().replace(/\\/g, '/');
  return sourceChatKey(rawChat) || (rawChat === '她自己' ? 'self' : file ? JSON.stringify([rawChat, file]) : '');
}

export function entryDedupScope(entry: Entry): string | null {
  const chat = entryChatScope(entry);
  const file = String(entry.src?.file ?? '').trim().replace(/\\/g, '/');
  const speakerId = String(entry.src?.speakerId ?? '').trim();
  const speaker = String(entry.src?.speaker ?? '').trim();
  if (!chat || (!speakerId && (!speaker || !file))) return null;
  return JSON.stringify([chat, speakerId ? `id:${speakerId}` : `name:${speaker}`, speakerId ? '' : file]);
}

function originalEventKey(entry: Entry): string | null {
  const chat = entryChatScope(entry);
  const msgId = String(entry.src?.msgId ?? '').trim();
  return chat && msgId ? JSON.stringify([chat, msgId]) : null;
}

function collisionSafeId(entry: Entry, storedById: Map<string, Entry[]>): string | null {
  const scope = entryDedupScope(entry);
  const event = originalEventKey(entry);
  let candidate = entry.id;
  let attempt = 0;
  while (storedById.has(candidate)) {
    const matches = storedById.get(candidate)!;
    if (!scope || matches.some((stored) => {
      const storedScope = entryDedupScope(stored);
      return !storedScope || storedScope === scope || (event !== null && event === originalEventKey(stored));
    })) return null;
    const suffix = createHash('sha256').update(JSON.stringify([scope, attempt])).digest('hex').slice(0, 12);
    candidate = `${entry.id}_s${suffix}`;
    attempt += 1;
  }
  return candidate;
}

export function canMergeEntries(first: Entry, second: Entry): boolean {
  if (!isActiveEntry(first) || !isActiveEntry(second)) return false;
  if (first.validity || second.validity || first.validityHistory?.length || second.validityHistory?.length) return false;
  const scope = entryDedupScope(first);
  if (!scope || scope !== entryDedupScope(second)) return false;
  return String(first.correctedFrom || first.id) !== String(second.correctedFrom || second.id);
}

function scopedContentKey(entry: Entry): string | null {
  const scope = entryDedupScope(entry);
  return scope ? JSON.stringify([scope, entryContentKey(entry), entry.validity ?? null, entry.validityHistory ?? []]) : null;
}

const entryWriteLocks = new Set<string>();

export function withEntryWriteLock<Result>(file: string, write: () => Result): Result {
  const target = resolve(file);
  if (entryWriteLocks.has(target)) return write();
  ensureDir(target);
  const lockFile = `${target}.write-lock`;
  const descriptor = openSync(lockFile, 'wx');
  entryWriteLocks.add(target);
  try {
    return write();
  } finally {
    entryWriteLocks.delete(target);
    closeSync(descriptor);
    unlinkSync(lockFile);
  }
}

/**
 * 追加一批命题：写前做三件事——
 * ① 补 gua（用 computeGua）；
 * ② 初值 weight（w_base × (1 + 惊讶度)）；
 * ③ 去重：同范围同 id / 同内容指纹跳过；跨范围 id 碰撞给新条稳定后缀；近重仅记录幂等观察。
 */
export function appendEntries(file: string, incoming: Entry[], opts?: { ownerId?: string; batch?: string; state?: EntryState; preserveWeight?: boolean; dedupMode?: 'shadow' | 'noop' }): { added: number; merged: number; scrubbed: number; entries: Entry[]; addedEntries: Entry[] } {
  return withEntryWriteLock(file, () => appendEntriesLocked(file, incoming, opts));
}

function appendEntriesLocked(file: string, incoming: Entry[], opts?: { ownerId?: string; batch?: string; state?: EntryState; preserveWeight?: boolean; dedupMode?: 'shadow' | 'noop' }): ReturnType<typeof appendEntries> {
  ensureDir(file);
  const existing = loadEntries(file);
  const added: Entry[] = [];
  // 惊讶度要跟「最近 200 条」比：库末尾 + 本批已经进来的（同批重复也要压）
  const recent: Entry[] = existing.slice(-SURPRISE_REF);
  // 索引一次建好：以前每条都 existing.some/find 一遍，是 O(N×M)，库大了抽取会卡
  const storedById = new Map<string, Entry[]>();
  for (const entry of existing) {
    const matches = storedById.get(entry.id) ?? [];
    matches.push(entry);
    storedById.set(entry.id, matches);
  }
  const byContent = new Map(existing.map((entry) => [scopedContentKey(entry), entry]).filter(([key]) => key !== null) as Array<[string, Entry]>);
  const candidates = [...existing];
  let merged = 0;
  let scrubbed = 0;
  let metadataChanged = false;

  for (const raw of incoming) {
    const e: Entry = { ...raw, level: normalizeLevel(raw.level) };
    // strict 模式（v0.7.1）：新抽出来的候选先标 pending，人工过一遍才进检索。
    // 放在写盘前打标，避免「先写成 active 再整库重写一遍」。
    if (opts?.state) e.state = opts.state;
    // 入库前脱敏（sanitize.ts）：手机号 / 身份证 / 银行卡 / 密码 / token 打码；
    // **QQ 号、群号保留明文** —— 认人、认场子、跨群隔离全靠它。
    // 必须先脱再算内容指纹，否则同一句话「带号/打码」两个版本会被当成两条。
    if (typeof e.text === 'string') {
      const clean = scrubText(e.text);
      if (clean !== e.text) {
        e.text = clean;
        scrubbed += 1;
      }
    }
    if (!e.tags) e.tags = [];
    if (!e.hits) e.hits = 0;
    if (!e.lastHitAt) e.lastHitAt = '';
    if (e.valence === undefined) e.valence = 0;
    // 初值权重 w0 = w_base × (1 + 惊讶度)（v4 §2.2，2026-10-30 真正接上）。
    // 惊讶度 = 1 - 与最近 200 条的最大 Jaccard：新事写重、老调重弹写轻，上限 2×。
    // 真正的计算放在去重之后（重复行不用算 200 次 Jaccard）；这里先取基线，gua 二爻也要它。
    const bw = baseWeight(opts?.ownerId, e.src?.speakerId);
    if (opts?.batch) e.batch = opts.batch;

    // 同范围或同事件的 id 保留旧行；明确跨范围碰撞只调整新条 id。
    const id = collisionSafeId(e, storedById);
    if (id === null) {
      const replay = storedById.get(e.id)?.find((stored) => scopedContentKey(stored) !== null && scopedContentKey(stored) === scopedContentKey(e));
      if (replay) metadataChanged = observeDuplicate(replay, e) || metadataChanged;
      merged++;
      continue;
    }
    e.id = id;
    // 同内容指纹也跳过 —— 换 id 方案之后不重复入库全靠这一条
    const key = scopedContentKey(e);
    if (key !== null && byContent.has(key)) {
      metadataChanged = observeDuplicate(byContent.get(key)!, e) || metadataChanged;
      merged++;
      continue;
    }

    const duplicate = candidates.find((stored) => isWriteDuplicate(e, stored));
    if (duplicate) {
      metadataChanged = observeDuplicate(duplicate, e) || metadataChanged;
      merged++;
      if (opts?.dedupMode !== 'noop') {
        const shadow: Entry = { ...e, dupOf: duplicate.id, invalid: true };
        added.push(shadow);
        candidates.push(shadow);
      }
      continue;
    }
    storedById.set(e.id, [e]);
    if (key !== null) byContent.set(key, e);

    // 只有「没给 weight」或「给的正好是基线」时才按惊讶度重算 ——
    // 导入/迁移显式写的 3.0 等数值保留；导入（v0.7.2）加 preserveWeight 后连
    // 「正好等于基线」的也原样保留（否则别处的权重会被这边的惊讶度悄悄改掉）。
    const explicit = Number(raw.weight);
    if (opts?.preserveWeight && Number.isFinite(explicit) && explicit > 0) {
      e.weight = explicit;
    } else if (!explicit || Math.abs(explicit - bw) < 1e-9) {
      const s = surpriseOf(String(e.text ?? ''), recent);
      e.weight = Math.round(bw * (1 + s) * 100) / 100;
      // 只有「我们自己按惊讶度算出来的」才标 wv=2（ladder.ts 的口径）：
      // 这时 weight 是纯原子值（base × (1+s)），晋升/自降留给读的时候现算。
      // 显式给了别的 weight（导入 / 迁移 / 人工回填）的条目一律保持老口径，
      // 因为它们给的那个数里已经混着历史倍率，再乘一遍就重复计了。
      if (e.wv === undefined) e.wv = 2;
    } else {
      e.weight = explicit;
    }

    e.gua = computeGua({
      valence: e.valence,
      weight: e.weight,
      lastHitAt: e.lastHitAt || null,
      t: e.t,
      region: e.region,
      // 四爻要拿「说话人」和主人比：优先用真实身份 speakerId（昵称比不出主人）
      speakerId: e.src?.speakerId ?? e.src?.speaker ?? null,
      text: e.text,
      ownerId: opts?.ownerId,
      baseWeight: bw,
    });
    added.push(e);
    candidates.push(e);
    // 本批内的新条目也要进「最近 200 条」，否则同一轮里的重复话不会被压低
    recent.push(e);
    if (recent.length > SURPRISE_REF) recent.shift();
  }

  if (metadataChanged) {
    saveEntries(file, existing.concat(added));
  } else if (added.length) {
    appendFileSync(file, added.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  }
  return { added: added.length, merged, scrubbed, entries: existing.concat(added), addedEntries: added };
}

/**
 * 原子写：同目录写 tmp 再 rename。
 *
 * 为什么要它：`saveEntries` 是**整库重写**（巩固 / 晋升 / 衰减都走它），
 * 直接 writeFileSync 时如果正好断电或进程被杀，entries.jsonl 会变成半截 —— 全库归零。
 * rename 在同一分区上是原子的，最坏情况只是旧文件还在。
 */
export function writeTextAtomic(file: string, text: string): void {
  ensureDir(file);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

/** 整库重写（巩固/晋升/衰减用；行数只增不删，只是字段更新）。 */
export function saveEntries(file: string, entries: Entry[]): void {
  withEntryWriteLock(file, () => writeTextAtomic(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n'));
}

export function loadDuplicateMergeSnapshots(memoryDir: string): DuplicateMergeSnapshot[] {
  const file = join(memoryDir, 'dedup-snapshots.json');
  if (!existsSync(file)) return [];
  const snapshots = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(snapshots) || snapshots.some((snapshot) => !snapshot || typeof snapshot.batchId !== 'string'
    || typeof snapshot.createdAt !== 'string' || !Array.isArray(snapshot.entries)
    || snapshot.entries.some((entry: DuplicateMergeSnapshot['entries'][number]) => !entry || typeof entry.id !== 'string'
      || !entry.before || typeof entry.before !== 'object' || Array.isArray(entry.before)))) {
    throw new Error('合并快照格式无效');
  }
  return snapshots;
}

export function saveDuplicateMergeSnapshots(memoryDir: string, snapshots: DuplicateMergeSnapshot[]): void {
  writeTextAtomic(join(memoryDir, 'dedup-snapshots.json'), JSON.stringify(snapshots.slice(-20), null, 2) + '\n');
}
