/**
 * paraphrase.ts —— 换说法召回自测（2026-11-05）
 *
 * 为什么不再用「拿正文子串当 query」：那种测法只能证明「这句话还在库里」，
 * 永远 5/5，把真正的问题（换个说法就想不起来）盖住了。11-05 实测：
 *   「你打狼人杀有什么教训」召回的是「你打狼人杀不是在星邮吗」「对我撒个娇吗」；
 *   「你昨天狼人杀怎么输的」召回的是星邮地点卡。
 * 这一组题就是拿人真会问的说法，去测 she 能不能想起对应的事，命中看 top3 里有没有关键词。
 *
 * 题目是固定的（不随库变），所以它是一份**回归基线**：今天能答上，改完代码还得能答上。
 * 新库/新事加题可以，但不要按「当前召回结果」反推 expect —— 那就又变成自欺了。
 */
import type { Entry } from './store.ts';
import { recallReranked } from './rerank.ts';

export type ParaphraseCase = {
  /** 一句「人真会这么问」的话 */
  q: string;
  /** top3 里任意一条正文包含其中任意一个词，就算想起来 */
  expect: string[];
  /** 这题在测什么（日志/面板给人看） */
  about: string;
};

export const PARAPHRASE_SET: ParaphraseCase[] = [
  { q: '打狼人杀老是被毒', expect: ['女巫'], about: '狼人杀教训' },
  { q: '你打狼人杀有什么教训', expect: ['女巫', '死法'], about: '狼人杀教训（换说法）' },
  { q: '你的星邮号是多少', expect: ['10046'], about: '星邮身份' },
  { q: '你平时在哪打狼人杀', expect: ['星邮'], about: '星邮地点' },
  { q: '星邮能玩什么', expect: ['狼人杀'], about: '星邮玩法' },
  { q: '客厅现在还能去吗', expect: ['客厅'], about: '客厅状态' },
  { q: '主人让你每天打几局', expect: ['打满', '打几局'], about: '打局许可' },
  { q: '花语乡是什么', expect: ['花语乡'], about: '花语乡' },
];

export type ParaphraseItem = {
  q: string;
  expect: string[];
  about: string;
  /** top3 里第一条命中的名次（1 起）；0 = 没命中 */
  rank: number;
  /** 没命中时把 top1 记下来，方便看它跑偏到哪 */
  top: string;
};

export type ParaphraseResult = {
  at: string;
  checked: number;
  hit: number;
  misses: { q: string; expect: string[]; about: string; top: string }[];
  items: ParaphraseItem[];
};

/** 跑一轮换说法自测：只读，不改条目。`aliases` 传线上那份，测的是端到端。 */
export function paraphraseRecall(
  entries: Entry[],
  opts?: { topK?: number; aliases?: Map<string, string[]>; now?: number; set?: ParaphraseCase[] },
): ParaphraseResult {
  const topK = Math.max(1, Math.min(8, Number(opts?.topK ?? 3) || 3));
  const set = opts?.set ?? PARAPHRASE_SET;
  const items: ParaphraseItem[] = [];
  let hit = 0;
  for (const c of set) {
    let rank = 0;
    let top = '';
    try {
      const rr = recallReranked(entries, c.q, {
        covMin: 0.18, cap: topK, stripEcho: false, poolTopK: 20, aliases: opts?.aliases,
      });
      top = rr.hits[0] ? String(rr.hits[0].text ?? '') : '';
      for (const [i, h] of rr.hits.entries()) {
        const text = String(h.text ?? '');
        if (c.expect.some((k) => k && text.includes(k))) {
          rank = i + 1;
          break;
        }
      }
    } catch {
      rank = 0;
    }
    if (rank > 0) hit += 1;
    items.push({ q: c.q, expect: c.expect, about: c.about, rank, top: top.slice(0, 60) });
  }
  return {
    at: new Date(opts?.now ?? Date.now()).toISOString(),
    checked: items.length,
    hit,
    misses: items.filter((x) => x.rank === 0).map((x) => ({ q: x.q, expect: x.expect, about: x.about, top: x.top })),
    items,
  };
}
