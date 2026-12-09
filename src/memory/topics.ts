/**
 * topics.ts —— 语义星系的话题聚类（2026-10-31）
 *
 * 为什么需要：语义星系从 0.6.4 起是「一条记忆一颗星」。真实库 154 条 fact/habit/preference，
 * 在星图上就是一团紫点，悬停全是「我去，还有大头照」「沙东是什么东西」这类原话 ——
 * 原话的抱怨是「太杂乱了，是所有的话语」。
 *
 * 做法：零依赖的中文 n-gram 聚类，不调模型、不落库、不改条目。
 *   ① 只取语义区（fact / habit / preference）的条目，先剥掉 [图片…] / [引用…] / URL；
 *   ② 每条抽 2–4 字候选词，踢掉纯功能字、停用词、人名、会话名；
 *   ③ 按「文档频率 × 词长」挑话题：至少 3 条记忆共用才算话题，最多 14 个；
 *   ④ 每条记忆只归一个话题（先被高分话题收走），返回话题 + 成员。
 *
 * 边界（说清楚，免得下次又困惑）：
 *   - 这不是分词。标签可能不完美（「后发动态」这种跨词 n-gram 已用停用词挡掉，但挡不干净），
 *     它只回答「哪几组话在反复说同一件事」；
 *   - 聚类是**只读视图**：库里的条目一条不动，没进话题的记忆仍在记忆导航里；
 *   - 点一颗话题星 → 记忆导航按「正文包含该词」过滤（nav.ts:matchNode），所以成员 ⊆ 含该词的条目。
 */
import type { Entry } from './store.ts';

/** 语义区：会被画进「语义星系」的条目类型。 */
const SEM_REGIONS = new Set(['fact', 'habit', 'preference', 'game']);

/** 纯功能字：候选词里只要出现一个，就不可能是话题名词。 */
export const STOP_CHARS = new Set(
  '的了是我你他她它们这那什么怎吗呢吧啊呀哦嗯和与就都也很还只被把给让对从到或但而因所如果虽然又再才更最不没要会能可以说想做用个些点一次年月日时分秒'.split(''),
);

/** 停用词 / 功能短语：整词命中，或作为子串出现（「后发动态」含「后发」）都不算话题。 */
export const STOP_TERMS = new Set((
  '我们 你们 他们 她们 这个 那个 这些 那些 什么 怎么 可以 就是 不是 没有 一个 一下 这样 那样 这么 那么 '
  + '已经 自己 大家 一直 以后 应该 可能 东西 事情 这种 那种 的话 还有 然后 而且 其实 只是 不要 不能 不会 '
  + '不用 一起 这里 那里 哪里 为什么 怎么样 多少 几个 一次 一点 时候 现在 今天 明天 昨天 觉得 知道 真的 '
  + '有点 每天 每次 平常 平时 经常 总是 从来 以前 之前 之后 最近 刚才 马上 但是 因为 所以 如果 虽然 或者 '
  + '并且 以及 对于 关于 只要 只有 不管 无论 引用 回复 消息 图片 名字 里面 去看 还没 也只 先说 后发 喜欢 '
  + '想要 需要 出来 起来 下来 上去 过去 回来 有些 这是 那是 一种 一定 一样 怎么 多少'
).split(/\s+/).filter(Boolean));

export type SemanticTopic = {
  /** 话题词（星图上的标签）。 */
  term: string;
  /** 归到这个话题的条目（按时间升序）。 */
  entries: Entry[];
  count: number;
  /** 组内最新一条的时间（ISO 串），决定话题星的清晰度。 */
  lastT: string;
  /** 组内出现最多的会话 / 说话人（连边用，连不上就不连）。 */
  topChat: string;
  topPerson: string;
};

/** 剥掉图片/引用/链接这类非语义外壳，只留正文。 */
export function cleanTopicText(input: unknown): string {
  return String(input ?? '')
    .replace(/\[[^\]]{0,32}\]/g, ' ')
    .replace(/「[^」]{0,60}」/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 一条记忆的 2–4 字候选词。 */
function ngramsOf(text: string): Set<string> {
  const s = text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
  const out = new Set<string>();
  for (let n = 2; n <= 4; n += 1) {
    for (let i = 0; i + n <= s.length; i += 1) out.add(s.slice(i, i + n));
  }
  return out;
}

const topOf = (m: Map<string, number>): string => {
  let best = '';
  let n = 0;
  for (const [k, v] of m) if (k && v > n) { best = k; n = v; }
  return best;
};

/**
 * 把语义区条目聚成话题。没有足够证据（语义条目太少 / 没有任何词被 3 条共用）时返回空数组，
 * 调用方应退回「一条记忆一颗星」——新库不然会一颗星都没有。
 */
export function semanticTopics(all: Entry[], opts?: { max?: number; minCount?: number }): SemanticTopic[] {
  const max = Math.max(1, Math.min(24, Number(opts?.max) || 14));
  const minCount = Math.max(2, Number(opts?.minCount) || 3);

  const docs = all
    .filter((e) => !e.invalid && !e.hidden && SEM_REGIONS.has(String(e.region || '')))
    .map((e) => ({ e, text: cleanTopicText(e.text) }))
    .filter((d) => d.text.length >= 4 && d.text.length <= 140);
  if (docs.length < minCount) return [];

  // 人名 / 会话名不进话题：它们属于「关系星桥」，在语义星系里再出现一次就是重复。
  const names = new Set<string>();
  for (const e of all) {
    const sp = String(e.src?.speaker ?? '').trim();
    if (sp) names.add(sp);
    const ch = String(e.src?.chat ?? '').replace(/[（(]\d{5,12}[）)]/g, '').trim();
    if (ch) names.add(ch);
  }
  const looksLikeName = (g: string): boolean => {
    for (const n of names) if (n.length >= 2 && (n.includes(g) || g.includes(n))) return true;
    return false;
  };

  const cand = new Map<string, { df: number; docs: Set<(typeof docs)[number]> }>();
  for (const d of docs) {
    for (const g of ngramsOf(d.text)) {
      if ([...g].some((ch) => STOP_CHARS.has(ch))) continue;
      if (STOP_TERMS.has(g)) continue;
      if (looksLikeName(g)) continue;
      let hitStop = false;
      for (const s of STOP_TERMS) if (s.length >= 2 && g.includes(s)) { hitStop = true; break; }
      if (hitStop) continue;
      const cur = cand.get(g) ?? { df: 0, docs: new Set<(typeof docs)[number]>() };
      cur.df += 1;
      cur.docs.add(d);
      cand.set(g, cur);
    }
  }

  const upper = Math.max(minCount + 2, Math.floor(docs.length * 0.30));
  const ranked = [...cand.entries()]
    .filter(([, v]) => v.df >= minCount && v.df <= upper)
    .map(([g, v]) => ({ g, ...v, score: v.df * (g.length >= 4 ? 1.8 : g.length === 3 ? 1.5 : 1) }))
    .sort((a, b) => b.score - a.score || a.g.localeCompare(b.g));

  const used = new Set<(typeof docs)[number]>();
  const picked: string[] = [];
  const groups: SemanticTopic[] = [];
  for (const c of ranked) {
    if (groups.length >= max) break;
    // 「狼人」与「狼人杀」只留更长更具体的那个
    if (picked.some((p) => p.includes(c.g) || c.g.includes(p))) continue;
    const members = [...c.docs].filter((d) => !used.has(d));
    if (members.length < minCount) continue;
    members.sort((a, b) => String(a.e.t || '').localeCompare(String(b.e.t || '')));
    const chatCount = new Map<string, number>();
    const personCount = new Map<string, number>();
    for (const m of members) {
      const ch = String(m.e.src?.chat ?? '').trim();
      if (ch) chatCount.set(ch, (chatCount.get(ch) ?? 0) + 1);
      const who = String(m.e.src?.speaker ?? '').trim();
      if (who) personCount.set(who, (personCount.get(who) ?? 0) + 1);
    }
    groups.push({
      term: c.g,
      entries: members.map((m) => m.e),
      count: members.length,
      lastT: members.reduce((mx, m) => (String(m.e.t || '') > mx ? String(m.e.t) : mx), ''),
      topChat: topOf(chatCount),
      topPerson: topOf(personCount),
    });
    picked.push(c.g);
    for (const m of members) used.add(m);
  }
  return groups.sort((a, b) => b.count - a.count);
}
