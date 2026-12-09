/**
 * resolve.ts —— 容错的条目寻址（D2，2026-11-06）
 *
 * 为什么要有：她拿到一个 id 之后，会记住「#a3f9」或者「这条是 11-04 那条」，
 * 但库里真正的 id 是 `e_20261104_私聊_12` 这种长串。现在工具一律要求精确 id，
 * 记错一位就是「库里没有这条」—— 而她下次不一定还会问同一件事。
 *
 * 所以：**解析不到不抛错，返回候选**。她把候选看一眼就能认出来，
 * 比让她重新检索省一轮。这条借的是 memory-weight 的 `resolveId()`：
 * 它认 `4821` / `#4821` / `20261028-0012`，找不到也回 3 张候选。
 *
 * 我们额外多认两种（本地 id 的形态跟它不同）：
 *   - `#e_20261104_私聊_12` / `e_20261104_私聊_12`：带不带井号都行；
 *   - 后缀唯一匹配：只给 `私聊_12` 也能中（**必须唯一**才认，否则给候选）。
 *
 * 纯 ESM TypeScript、零依赖。
 */
import type { Entry } from './store.ts';

export type Resolved = {
  entry: Entry | null;
  /** 解析不到时给的候选（最多 3 条，按时间从新到旧）。 */
  candidates: Entry[];
  /** 一句话说明为什么没中（给回执用，不猜）。 */
  note?: string;
};

const MAX_CANDIDATES = 3;

/** 去掉井号、空白、首尾引号。 */
function clean(input: unknown): string {
  return String(input ?? '').replace(/^[#＃\s'"]+/, '').replace(/[\s'"]+$/, '');
}

/**
 * 在一个条目数组里找 id。
 *
 * @param input 她给的 id：`#xxx` / `xxx` / `xxx` 的后缀都行
 * @param entries 全量条目（不作过滤，调用方自己决定）
 */
export function resolveEntryId(input: unknown, entries: Entry[]): Resolved {
  const want = clean(input);
  if (!want) return { entry: null, candidates: entries.slice(-MAX_CANDIDATES), note: '没给 id' };

  // ① 精确
  const exact = entries.find((e) => String(e.id) === want);
  if (exact) return { entry: exact, candidates: [] };

  // ② 后缀 / 包含，**必须唯一**：两条都中就给候选，不替她挑
  const hits = entries.filter((e) => String(e.id).endsWith(want) || String(e.id).includes(want));
  if (hits.length === 1) return { entry: hits[0], candidates: [] };
  if (hits.length > 1) {
    return {
      entry: null,
      candidates: hits.slice(0, MAX_CANDIDATES),
      note: `「${want}」对上了 ${hits.length} 条，得说得更准一点`,
    };
  }

  // ③ 全文里出现这个 id 片段？不猜。给最近的几条当候选。
  const recent = [...entries].sort((a, b) => (Date.parse(b.t) || 0) - (Date.parse(a.t) || 0));
  return {
    entry: null,
    candidates: recent.slice(0, MAX_CANDIDATES),
    note: `库里没有 ${want}`,
  };
}

/** 把候选拼成一行回执（不写 id 完整串，太长；给前 24 字正文 + 短 id）。 */
export function candidatesHint(candidates: Entry[]): string {
  if (!candidates.length) return '';
  const parts = candidates.map((e) => `#${String(e.id).slice(-12)}「${String(e.text ?? '').slice(0, 24)}」`);
  return `最近的几条是：${parts.join('、')}`;
}
