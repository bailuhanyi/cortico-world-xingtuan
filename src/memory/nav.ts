/**
 * nav.ts —— 面板「记忆导航」与「记忆检视」的只读数据层（2026-10-30 晚）
 *
 * 为什么单独一层：面板要的是「按什么分类、每条记忆有哪些参数」，
 * 这跟检索（search.ts）和巩固（consolidate.ts）都不是一回事；放在 world.ts 里会让那个文件继续膨胀。
 * 这里全是纯函数：输入 entries，输出分类/过滤结果/单条参数，单测不需要起进程。
 *
 * 两个能力：
 *   · 记忆导航（buildNav / queryEntries）：按 类型/会话/人/情绪/等级/重要度/日期/标签/状态 分面浏览 +
 *     关键词搜索 + 排序 + 分页；也支持「先点星图上的某个节点，再看这个节点下的记忆」。
 *   · 记忆检视（describeEntry）：一条记忆的全部参数 —— 时间/权重/情绪/卦爻/重要度五因子/复习/出处。
 *
 * 只读：不写盘、不改条目。
 */
import type { Entry } from './store.ts';
import { baseWeight, normalizeLevel } from './store.ts';
import { decayOf, recallFidelity, reviewBoostOf, tauDaysFor, FIDELITY_HINT, type RecallFidelity } from './decay.ts';
import { ladderOf } from './ladder.ts';
import { importanceFactors, type ImpFactors } from './imp.ts';
import { computeGua, HIGH_WEIGHT_RATIO } from './gua.ts';

/** 记忆类型（region）的中文名。跟星图分区不是一套（region 更细，分区是聚合后的）。 */
export const REGION_NAME: Record<string, string> = {
  self: '自我',
  fact: '事实',
  preference: '偏好',
  habit: '习惯',
  relation: '关系',
  game: '游戏',
  episode: '情景',
  flash: '情绪闪回',
  language: '会话',
  unknown: '未分类',
};

const LEVEL_NAME: Record<string, string> = { core: '核心', important: '重要', normal: '普通' };

export type NavItem = { key: string; name: string; count: number };
export type NavFacet = { key: string; name: string; hint: string; items: NavItem[] };

/** 记忆导航的分面总览。 */
export type NavOverview = {
  total: number;
  alive: number;
  merged: number;
  hidden: number;
  facets: NavFacet[];
  regionNames: Record<string, string>;
};

const byCount = (a: NavItem, b: NavItem): number => b.count - a.count || a.name.localeCompare(b.name, 'zh');

/** 会话/人名去噪：把换行、连续空白压平。 */
function clean(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** 一条记忆「属于谁」：主人优先认号；其余用昵称。 */
export function personOf(e: Entry, ownerId?: string): string {
  const id = clean(e.src?.speakerId);
  const sp = clean(e.src?.speaker);
  const owner = clean(ownerId);
  if (owner && id === owner) return '主人';
  if (sp === '主人') return '主人';
  return sp || '（未知）';
}

/** imp 分档（跟 decay.ts 的 τ 分档同源：core ≥70 / important ≥45 / normal ≥20 / 其余低沉）。 */
export function impBandOf(imp: number | undefined): 'core' | 'important' | 'normal' | 'low' {
  const v = Number(imp);
  if (!Number.isFinite(v) || v <= 0) return 'low';
  if (v >= 70) return 'core';
  if (v >= 45) return 'important';
  if (v >= 20) return 'normal';
  return 'low';
}

/**
 * 分面总览。
 * @param entries 全部条目（含 invalid/hidden —— 导航要能看见「已合并 / 已隐藏」多少条）
 */
export function buildNav(entries: Entry[], opts?: { ownerId?: string; top?: number; now?: number; state?: string }): NavOverview {
  const ownerId = clean(opts?.ownerId);
  const now = Number(opts?.now) || Date.now();
  const top = Math.max(5, Math.min(50, Number(opts?.top ?? 14)));
  const total = entries.length;
  let merged = 0;
  let hidden = 0;
  const wantedState = clean(opts?.state).toLowerCase();
  const expired = (e: Entry) => Boolean(e.validity?.validTo && Date.parse(String(e.validity.validTo)) <= now);
  const stateMatches = (e: Entry) => {
    if (!wantedState) return true;
    if (wantedState === 'expired') return expired(e);
    if (wantedState === 'pinned' || wantedState === 'pin') return e.pin === true;
    if (wantedState === 'active') return String(e.state ?? 'active') === 'active' && !expired(e);
    return String(e.state ?? 'active') === wantedState;
  };
  const kept = entries.filter((e) => {
    if (e.invalid) { merged += 1; return false; }
    if (e.hidden) { hidden += 1; return false; }
    return stateMatches(e);
  });

  const countBy = (fn: (e: Entry) => string | string[] | null): Map<string, number> => {
    const m = new Map<string, number>();
    for (const e of kept) {
      const k = fn(e);
      const keys = Array.isArray(k) ? k : k ? [k] : [];
      for (const key of keys) if (key) m.set(key, (m.get(key) ?? 0) + 1);
    }
    return m;
  };
  const itemsOf = (m: Map<string, number>, nameOf?: (k: string) => string, limit = top): NavItem[] =>
    [...m.entries()]
      .map(([key, count]) => ({ key, name: nameOf ? nameOf(key) : key, count }))
      .sort(byCount)
      .slice(0, limit);

  const regions = countBy((e) => String(e.region || 'unknown'));
  const chats = countBy((e) => clean(e.src?.chat));
  const people = countBy((e) => personOf(e, ownerId));
  const levels = countBy((e) => normalizeLevel(e.level));
  const bands = countBy((e) => impBandOf(e.imp));
  const days = countBy((e) => String(e.t || '').slice(0, 10));
  // 「标签」分面在真实库里没用：extract 写进 tags 的几乎全是会话名/说话人，
  // 过滤掉之后一条不剩（2026-10-30 实测 351 条 → 0 个标签）。
  // 换成两个真正能指导行动的维度：清晰度（哪些快忘了）和想起次数（哪些常被想起）。
  const fresh = countBy((e) => {
    const d = decayOf(e, now);
    return d >= 0.7 ? 'high' : d >= 0.35 ? 'mid' : 'low';
  });
  const recall = countBy((e) => {
    const n = Number(e.recallCount) || 0;
    return n <= 0 ? 'never' : n <= 2 ? 'some' : 'often';
  });
  let pins = 0;
  let hots = 0;
  let lowConf = 0;
  let selfMiss = 0;
  for (const e of kept) {
    if (e.pin) pins += 1;
    if (e.hot === false) hots += 1;
    if (Number.isFinite(Number(e.tConf)) && Number(e.tConf) < 0.7) lowConf += 1;
    if (Number(e.selfMiss) > 0) selfMiss += 1;
  }

  const stateCount = { pending: 0, rejected: 0, superseded: 0, rolled_back: 0, archived: 0 } as Record<string, number>;
  for (const e of kept) {
    const s = String(e.state ?? 'active');
    if (s in stateCount) stateCount[s] += 1;
  }

  // 「她自己」分面（2026-11-02）：她说过的话 / 周反思 / 只剩「别人说她」。
  // 为什么单开一档：类型里的「自我」原本几乎全是别人对她说的话（「你11月1日有什么安排」），
  // 她自己的话和反思混在里面根本翻不出来。
  let mineSay = 0;
  let mineReflect = 0;
  let mineAbout = 0;
  for (const e of kept) {
    const tags = (e.tags || []).map((x) => clean(x));
    if (tags.includes('她说的')) mineSay += 1;
    if (tags.includes('周反思')) mineReflect += 1;
    if (String(e.region || '') === 'self' && !tags.includes('她说的') && !tags.includes('周反思')) mineAbout += 1;
  }
  const mineItems: NavItem[] = [
    { key: 'say', name: '她说过的话', count: mineSay },
    { key: 'reflect', name: '周反思', count: mineReflect },
    { key: 'about', name: '别人说她', count: mineAbout },
  ].filter((x) => x.count > 0);

  const stateItems: NavItem[] = [
    { key: 'pin', name: '钉子（永不忘）', count: pins },
    { key: 'lowConf', name: '时间不确定', count: lowConf },
    { key: 'selfMiss', name: '自测失手过', count: selfMiss },
    { key: 'cold', name: '已下沉（热库外）', count: hots },
    { key: 'pending', name: '待审（不参与检索）', count: stateCount.pending },
    { key: 'rejected', name: '已拒绝', count: stateCount.rejected },
    { key: 'superseded', name: '已被新版替换', count: stateCount.superseded },
    { key: 'rolled_back', name: '已回滚（旧版）', count: stateCount.rolled_back },
    { key: 'archived', name: '已归档', count: stateCount.archived },
    { key: 'merged', name: '已合并（不参与检索）', count: merged },
    { key: 'hidden', name: '已隐藏', count: hidden },
  ].filter((x) => x.count > 0);

  const facets: NavFacet[] = [
    { key: 'region', name: '类型', hint: '她记的是哪一类事', items: itemsOf(regions, (k) => REGION_NAME[k] || k) },
    { key: 'mine', name: '她自己', hint: '她说过的话 / 周反思 / 别人说她', items: mineItems },
    { key: 'chat', name: '会话', hint: '在哪说的', items: itemsOf(chats) },
    { key: 'person', name: '人', hint: '谁说的（主人优先认号）', items: itemsOf(people) },
    { key: 'level', name: '等级', hint: '巩固后的等级（核心 / 重要 / 普通）', items: itemsOf(levels, (k) => LEVEL_NAME[k] || k) },
    {
      key: 'imp', name: '重要度', hint: '五因子打分分档（≥70 核心 / ≥45 重要 / ≥20 普通 / 更低）', items: itemsOf(bands, (k) => ({ core: '核心（≥70）', important: '重要（45–69）', normal: '普通（20–44）', low: '低沉（<20）' } as Record<string, string>)[k] || k),
    },
    { key: 'day', name: '日期', hint: '按发生日期', items: itemsOf(days, (k) => (k ? k.slice(5) : '（无日期）')) },
    {
      key: 'fresh', name: '清晰度', hint: '衰减后的清晰度：≥70% 清楚 / 35–70% 模糊 / <35% 只剩印象',
      items: itemsOf(fresh, (k) => ({ high: '清楚（≥70%）', mid: '模糊（35–70%）', low: '只剩印象（<35%）' } as Record<string, string>)[k] || k),
    },
    {
      key: 'recall', name: '想起', hint: '被自动回想碰过几次（复习回路）',
      items: itemsOf(recall, (k) => ({ never: '没被想起过', some: '想起过 1–2 次', often: '常被想起（3+）' } as Record<string, string>)[k] || k),
    },
    { key: 'state', name: '状态', hint: '钉子 / 时间不确定 / 已合并 / 已隐藏…', items: stateItems },
  ]
    .filter((f) => f.items.length > 0)
    // 2026-10-30 晚：只有一个桶装下全部的分面对当前库没有区分度（实测「清晰度」357 条全清楚），
    // 白占一个页签。收起来；等老记忆真的淡下去，它会自己回来。类型是主分面，永远留。
    // 2026-11-02：「她自己」也永远留 —— 它就是为「翻她自己的话」开的，藏起来等于没做。
    .filter((f) => f.key === 'region' || f.key === 'mine' || f.items.filter((x) => x.count > 0).length > 1);

  return { total, alive: kept.length, merged, hidden, facets, regionNames: REGION_NAME };
}

export type EntryRow = {
  id: string;
  text: string;
  t: string;
  region: string;
  regionName: string;
  level: string;
  weight: number;
  imp: number;
  impStreak: number;
  valence: number;
  hits: number;
  recallCount: number;
  lastSeenAt: string;
  pin: boolean;
  hot: boolean;
  tConf: number;
  tags: string[];
  speaker: string;
  /** 归属人（主人会归一成「主人」）—— 检视页的「看这个人的记忆」用它 */
  person: string;
  chat: string;
  file: string;
  line: number;
  ageDays: number;
  tauDays: number;
  decay: number;
  fidelity: RecallFidelity;
  /** 已合并 / 已隐藏（只有状态分面能看到） */
  dead: '' | 'merged' | 'hidden';
  /** 治理状态（v0.7.1）：缺省 active */
  state: string;
  rev: number;
  supersededBy: string;
  supersedes: string[];
  validity: Entry['validity'] | null;
  atomicCount: number;
};

/** 一条记忆的「列表行」：检视需要的参数都在这里（详情页再用 describeEntry 补五因子/卦爻/出处）。 */
export function rowOf(e: Entry, opts?: { now?: number; ownerId?: string; atomicCount?: number }): EntryRow {
  const now = opts?.now ?? Date.now();
  const t = Date.parse(String(e.t || '')) || now;
  // C 批（2026-11-06）：权重 / 衰减 / 档位一律从 ladderOf 取 —— 面板看到的数字
  // 和注入时用的措辞是同一个函数算出来的，不再各算各的（decay.ts:15-19 的隐患）。
  const l = ladderOf(e, now, { ownerId: opts?.ownerId });
  return {
    id: String(e.id || ''),
    text: String(e.text || ''),
    t: String(e.t || ''),
    region: String(e.region || 'unknown'),
    regionName: REGION_NAME[String(e.region || 'unknown')] || String(e.region || ''),
    level: normalizeLevel(e.level),
    weight: l.weight,
    imp: Number(e.imp) || 0,
    impStreak: Number(e.impStreak) || 0,
    valence: Number(e.valence) || 0,
    hits: Number(e.hits) || 0,
    recallCount: Number(e.recallCount) || 0,
    lastSeenAt: String(e.lastSeenAt || ''),
    pin: e.pin === true,
    hot: e.hot !== false,
    tConf: Number.isFinite(Number(e.tConf)) ? Number(e.tConf) : 1,
    tags: (e.tags || []).map((x) => clean(x)).filter(Boolean).slice(0, 8),
    speaker: clean(e.src?.speaker),
    person: personOf(e, opts?.ownerId),
    chat: clean(e.src?.chat),
    file: String(e.src?.file || ''),
    line: Number(e.src?.line) || 0,
    ageDays: Math.max(0, (now - t) / 86400000),
    tauDays: l.tau,
    decay: l.decay,
    fidelity: l.stage,
    dead: e.invalid ? 'merged' : e.hidden ? 'hidden' : '',
    state: String(e.state ?? 'active'),
    rev: Number(e.rev) || 1,
    supersededBy: String(e.supersededBy || e.replacedBy || ''),
    supersedes: Array.isArray(e.supersedes) ? e.supersedes.map(String) : (e.validity?.supersedes ? [String(e.validity.supersedes)] : []),
    validity: e.validity ?? null,
    atomicCount: Math.max(1, Number(opts?.atomicCount) || 1),
  };
}

export type EntryQuery = {
  facet?: string;
  value?: string;
  q?: string;
  /** time（默认，新→旧）/ weight / imp / hits / decay（最该忘的在前） */
  sort?: string;
  offset?: number;
  limit?: number;
  /** 星图节点过滤：点某颗星之后只看它下面的记忆 */
  nodeKind?: string;
  nodeLabel?: string;
  nodeUid?: string;
  includeDead?: boolean;
  /** 轻量状态快捷筛选：active / superseded / expired / pinned。 */
  state?: string;
};

export type EntryQueryResult = { total: number; offset: number; limit: number; rows: EntryRow[] };

const digitsOf = (s: string): string => (/(\d{5,})/.exec(String(s || '')) || [])[1] || '';

/** 单条是否命中某个分面。 */
export function matchFacet(e: Entry, facet: string, value: string, opts?: { ownerId?: string; now?: number }): boolean {
  const v = clean(value);
  if (!facet || !v) return true;
  switch (facet) {
    case 'region': return String(e.region || 'unknown') === v;
    case 'mine': {
      // 她自己：她说过的话 / 周反思 / 剩下的「别人说她」
      const tags = (e.tags || []).map((x) => clean(x));
      const say = tags.includes('她说的');
      const reflect = tags.includes('周反思');
      if (v === 'say') return say;
      if (v === 'reflect') return reflect;
      if (v === 'about') return String(e.region || '') === 'self' && !say && !reflect;
      return true;
    }
    case 'chat': return clean(e.src?.chat) === v;
    case 'person': return personOf(e, opts?.ownerId) === v;
    case 'emotion': {
      const val = Number(e.valence) || 0;
      return (val > 0 ? 'pos' : val < 0 ? 'neg' : 'neutral') === v;
    }
    case 'level': return normalizeLevel(e.level) === v;
    case 'imp': return impBandOf(e.imp) === v;
    case 'day': return String(e.t || '').slice(0, 10) === v;
    case 'fresh': {
      const d = decayOf(e, opts?.now ?? Date.now());
      return (d >= 0.7 ? 'high' : d >= 0.35 ? 'mid' : 'low') === v;
    }
    case 'recall': {
      const n = Number(e.recallCount) || 0;
      return (n <= 0 ? 'never' : n <= 2 ? 'some' : 'often') === v;
    }
    case 'tag': return (e.tags || []).some((x) => clean(x) === v);
    case 'state':
      if (v === 'pin') return e.pin === true;
      if (v === 'lowConf') return Number(e.tConf) < 0.7;
      if (v === 'selfMiss') return Number(e.selfMiss) > 0;
      if (v === 'cold') return e.hot === false;
      if (v === 'merged') return e.invalid === true;
      if (v === 'hidden') return e.hidden === true;
      if (v === 'pending' || v === 'rejected' || v === 'superseded' || v === 'rolled_back' || v === 'archived') {
        return String(e.state ?? 'active') === v;
      }
      if (v === 'active') return String(e.state ?? 'active') === 'active';
      if (v === 'expired') return Boolean(e.validity?.validTo && Date.parse(String(e.validity.validTo)) <= (opts?.now ?? Date.now()));
      if (v === 'pinned' || v === 'pin') return e.pin === true;
      return true;
    default: return true;
  }
}

/** 星图节点 → 记忆。人物按昵称或 QQ 号；会话按名字或号码；情绪/话题按正文包含。 */
export function matchNode(e: Entry, q: EntryQuery): boolean {
  const kind = clean(q.nodeKind);
  const label = clean(q.nodeLabel);
  const uid = clean(q.nodeUid);
  if (!kind) return true;
  if (kind === 'person') {
    if (uid && clean(e.src?.speakerId) === uid) return true;
    return Boolean(label) && clean(e.src?.speaker) === label;
  }
  if (kind === 'chat') {
    const chat = clean(e.src?.chat);
    if (!chat) return false;
    if (label && chat === label) return true;
    const d = digitsOf(label) || digitsOf(uid) || digitsOf(q.value || '');
    return Boolean(d) && chat.includes(d);
  }
  // 语义星：节点 id 就是 `fact:<条目id>`，直接按 id 对上
  if (kind === 'fact') {
    const id = uid.startsWith('fact:') ? uid.slice(5) : '';
    if (id) return String(e.id || '') === id;
    return Boolean(label) && String(e.text || '').includes(label);
  }
  // emotion / topic / sticker：正文包含那个词
  return Boolean(label) && String(e.text || '').includes(label);
}

/** 记忆导航列表：分面过滤 + 关键词 + 节点过滤 + 排序 + 分页。 */
export function queryEntries(entries: Entry[], q: EntryQuery = {}, opts?: { now?: number; ownerId?: string }): EntryQueryResult {
  const now = opts?.now ?? Date.now();
  const ownerId = clean(opts?.ownerId);
  const facet = clean(q.facet);
  const value = clean(q.value);
  const stateFilter = clean(q.state).toLowerCase();
  const needle = clean(q.q).toLowerCase();
  // v0.7.1：非 active 的状态也算「不参与检索的」—— 默认列表只看生效中的，
  // 点「状态 → 待审/已拒绝/已被新版替换…」才看那些（它们仍在库里，可恢复）。
  const DEAD_STATES = new Set(['pending', 'rejected', 'superseded', 'rolled_back', 'archived']);
  const deadOf = (e: Entry): boolean => Boolean(e.invalid || e.hidden || DEAD_STATES.has(String(e.state ?? 'active')));
  const expired = (e: Entry): boolean => Boolean(e.validity?.validTo && Date.parse(String(e.validity.validTo)) <= now);
  const quickStateMatch = (e: Entry): boolean => {
    if (!stateFilter) return true;
    if (stateFilter === 'expired') return expired(e);
    if (stateFilter === 'pinned' || stateFilter === 'pin') return e.pin === true;
    if (stateFilter === 'active') return String(e.state ?? 'active') === 'active' && !expired(e);
    return String(e.state ?? 'active') === stateFilter;
  };
  const effectiveFacetValue = facet === 'status' ? value : value;
  // A quick status filter must be able to surface governance states even while another facet is selected.
  const requestedDeadState = stateFilter && (DEAD_STATES.has(stateFilter) || stateFilter === 'merged' || stateFilter === 'hidden');
  const wantDead = (facet === 'state' && (effectiveFacetValue === 'merged' || effectiveFacetValue === 'hidden' || DEAD_STATES.has(effectiveFacetValue)))
    || Boolean(requestedDeadState);
  const limit = Math.max(1, Math.min(100, Number(q.limit) || 20));
  const offset = Math.max(0, Number(q.offset) || 0);

  let list = entries.filter((e) => {
    const dead = deadOf(e);
    if (dead !== wantDead) return false;
    if (!quickStateMatch(e)) return false;
    if (!matchFacet(e, facet, value, { ownerId, now })) return false;
    if (!matchNode(e, q)) return false;
    if (needle) {
      const hay = `${e.text || ''} ${e.src?.speaker || ''} ${e.src?.chat || ''} ${(e.tags || []).join(' ')}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const sort = clean(q.sort) || 'time';
  list = list.slice().sort((a, b) => {
    switch (sort) {
      case 'weight': return (Number(b.weight) || 0) - (Number(a.weight) || 0);
      case 'imp': return (Number(b.imp) || 0) - (Number(a.imp) || 0);
      case 'hits': return (Number(b.hits) || 0) - (Number(a.hits) || 0);
      case 'decay': return decayOf(a, now) - decayOf(b, now);
      default: return String(b.t || '').localeCompare(String(a.t || ''));
    }
  });

  const atomicCounts = new Map<string, number>();
  for (const e of entries) {
    const key = `${String(e.src?.file || '')}\u0000${Number(e.src?.line) || 0}`;
    if (key !== '\u0000') atomicCounts.set(key, (atomicCounts.get(key) || 0) + 1);
  }
  return { total: list.length, offset, limit, rows: list.slice(offset, offset + limit).map((e) => {
    const key = `${String(e.src?.file || '')}\u0000${Number(e.src?.line) || 0}`;
    return rowOf(e, { now, ownerId, atomicCount: atomicCounts.get(key) || 1 });
  }) };
}

export type GuaBit = { bit: number; name: string; on: boolean; why: string };
export type EntryDetail = {
  row: EntryRow;
  raw: Record<string, unknown>;
  derived: {
    ageDays: number;
    tauDays: number;
    decay: number;
    fidelity: RecallFidelity;
    fidelityHint: string;
    reviewBoost: number;
    baseWeight: number;
    ownerBonus: number;
    retrievalWeight: number;
    impFactors: ImpFactors;
    impBand: string;
    gua: { code: number; bits: GuaBit[] };
  };
};

/**
 * 单条记忆的全部参数（检视页）。
 * 口径必须跟检索/巩固一致：τ 用 decay.ts、检索权重用 search.ts 的同一套、
 * 五因子用 imp.ts 的 importanceFactors —— 否则「检视」看到的是另一套数字。
 */
export function describeEntry(
  e: Entry,
  opts?: { now?: number; ownerId?: string; retrievalWeight?: number },
): EntryDetail {
  const now = opts?.now ?? Date.now();
  const ownerId = clean(opts?.ownerId);
  const row = rowOf(e, { now, ownerId });
  const bw = baseWeight(ownerId || e.ownerId, e.src?.speakerId);
  const ownerBonus = ownerId && clean(e.src?.speakerId) === ownerId ? 1.8 : 1;
  const code = Number.isFinite(Number(e.gua)) ? Number(e.gua) : computeGua({
    valence: Number(e.valence) || 0,
    weight: Number(e.weight) || 0,
    lastHitAt: e.lastHitAt || null,
    t: String(e.t || ''),
    region: String(e.region || ''),
    speakerId: clean(e.src?.speakerId) || null,
    text: String(e.text || ''),
    ownerId: ownerId || e.ownerId,
    baseWeight: bw,
  });
  const last = e.lastHitAt ? new Date(String(e.lastHitAt).replace(' ', 'T')) : new Date(String(e.t || ''));
  const daysSinceHit = Number.isFinite(last.getTime()) ? (now - last.getTime()) / 86400000 : Infinity;
  const highWeight = bw * HIGH_WEIGHT_RATIO;
  const bits: GuaBit[] = [
    { bit: 1, name: '初爻 · 情绪', on: (code & 1) === 1, why: `情绪价 ${Number(e.valence) || 0}（非负为阳）` },
    { bit: 2, name: '二爻 · 权重', on: (code & 2) === 2, why: `weight ${Number(e.weight) || 0}${Number(e.weight) >= highWeight ? ' ≥' : ' <'} 基线×1.5（${highWeight}）` },
    { bit: 4, name: '三爻 · 近30天命中', on: (code & 4) === 4, why: Number.isFinite(daysSinceHit) ? `${Math.round(daysSinceHit)} 天前命中` : '没有命中记录' },
    { bit: 8, name: '四爻 · 主人/自我', on: (code & 8) === 8, why: ownerBonus > 1 ? '主人说的' : '不是主人 / 不是自我区' },
    { bit: 16, name: '五爻 · 含事实', on: (code & 16) === 16, why: /[\d「]/.test(String(e.text || '')) ? '含数字 / 日期 / 专名' : '没有数字或专名' },
    { bit: 32, name: '上爻 · 7天内', on: (code & 32) === 32, why: `${Math.max(0, Math.round(row.ageDays))} 天前发生` },
  ];
  const raw: Record<string, unknown> = { ...e, src: { ...(e.src || {}) } };
  delete raw.vec;
  raw.vecDim = Array.isArray(e.vec) ? e.vec.length : 0;

  return {
    row,
    raw,
    derived: {
      ageDays: row.ageDays,
      tauDays: row.tauDays,
      decay: row.decay,
      fidelity: row.fidelity,
      fidelityHint: FIDELITY_HINT[row.fidelity] || '',
      reviewBoost: reviewBoostOf(e),
      baseWeight: bw,
      ownerBonus,
      retrievalWeight: opts?.retrievalWeight ?? 0,
      impFactors: importanceFactors(e, { now, ownerIds: ownerId ? [ownerId] : [] }),
      impBand: impBandOf(e.imp),
      gua: { code, bits },
    },
  };
}
